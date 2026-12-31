import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { Config, config, ConfigKey, Field, logger, type LogRecord, Secret } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  configChanges,
  SecretReadError,
  secretSources,
  SecretTimeoutError,
} from '@leyyo/app-config';
import {
  credentials,
  type handleUnaryCall,
  loadPackageDefinition,
  Server,
  ServerCredentials,
  type ServiceDefinition,
  status,
} from '@grpc/grpc-js';
import { fromJSON } from '@grpc/proto-loader';
import { GoogleSecretStore, SecretManagerServiceClient } from '@leyyo/app-config-gcp';

@Config('config.test.GcpDb', { prefix: 'GCP_TEST_DB', path: 'config.test.gcp-db' })
class DbConfig {
  @Field('leyyo.core.PlainText')
  @Secret()
  @ConfigKey()
  password = 'none';
}

/** The project of the tests by its id, and by the number the service answers with. */
const PROJECT = 'shop';
const PROJECT_NUMBER = '123456789012';
const SERVICE = 'google.cloud.secretmanager.v1.SecretManagerService';

/** A version of a secret in memory; its number is its place in the list. */
interface GcpVersion {
  readonly data: Uint8Array;
  state: 'ENABLED' | 'DISABLED' | 'DESTROYED';
}

/** The service of Secret Manager, from the protos the SDK ships. */
function serviceOf(): ServiceDefinition {
  const protos = createRequire(import.meta.url)(
    '@google-cloud/secret-manager/build/protos/protos.json',
  ) as Parameters<typeof fromJSON>[0];
  const root = loadPackageDefinition(
    fromJSON(protos, { longs: String, defaults: true }),
  ) as unknown as {
    google: {
      cloud: { secretmanager: { v1: { SecretManagerService: { service: ServiceDefinition } } } };
    };
  };
  return root.google.cloud.secretmanager.v1.SecretManagerService.service;
}

/**
 * GCP Secret Manager in memory: a gRPC server of this process that the real SDK client calls, so
 * the SDK itself (google-gax, its retries included) turns each answer into what an application
 * sees. It answers `AccessSecretVersion` as the API reference of Secret Manager and the status
 * codes of gRPC (`google.rpc.Code`) say: `NOT_FOUND` (5) for a secret or a version that is not
 * there, `FAILED_PRECONDITION` (9) for a disabled or a destroyed version (`latest` is the newest
 * version, whatever its state), `PERMISSION_DENIED` (7) for an account without
 * `secretmanager.versions.access`; the version read is named with the number of the project. It
 * takes calls without credentials, so `UNAUTHENTICATED` is not covered. Not checked against a real
 * account (app-13).
 */
class SecretManagerMemory {
  /** The name of every version asked, as the server got it. */
  readonly asked: string[] = [];
  private readonly _secrets = new Map<string, GcpVersion[]>();
  private readonly _denied = new Set<string>();
  private readonly _server = new Server();
  private readonly _clients: SecretManagerServiceClient[] = [];
  private _port = 0;

  /** Starts the server on a free port of this machine. */
  async start(): Promise<this> {
    const access: handleUnaryCall<{ name: string }, unknown> = (call, done) => {
      this.asked.push(call.request.name);
      const answer = this._access(call.request.name);
      if ('code' in answer) {
        done(answer);
      } else {
        done(null, answer);
      }
    };
    this._server.addService(serviceOf(), { AccessSecretVersion: access });
    this._port = await new Promise<number>((resolve, reject) => {
      this._server.bindAsync('127.0.0.1:0', ServerCredentials.createInsecure(), (e, port) => {
        if (e === null) {
          resolve(port);
        } else {
          reject(e);
        }
      });
    });
    return this;
  }

  /** Closes the clients made here and the server. */
  async stop(): Promise<void> {
    await Promise.all(this._clients.map((c) => c.close()));
    this._server.forceShutdown();
  }

  /** A client of the real SDK that talks to this memory, or to another port of this machine. */
  client(port = this._port, timeoutMs?: number): SecretManagerServiceClient {
    // Retries start after 20 ms instead of 2 s, so a test of a service that is away stays short;
    // the proxy variables of the machine never route a call to this machine.
    const quick = {
      initial_retry_delay_millis: 20,
      retry_delay_multiplier: 1.3,
      max_retry_delay_millis: 100,
      initial_rpc_timeout_millis: timeoutMs ?? 0,
      rpc_timeout_multiplier: 1,
      max_rpc_timeout_millis: timeoutMs ?? 0,
      total_timeout_millis: timeoutMs ?? 0,
    };
    const client = new SecretManagerServiceClient({
      servicePath: '127.0.0.1',
      port,
      sslCreds: credentials.createInsecure(),
      'grpc.enable_http_proxy': 0,
      ...(timeoutMs === undefined
        ? {}
        : {
            clientConfig: {
              interfaces: {
                [SERVICE]: {
                  retry_codes: { unavailable: ['UNAVAILABLE'] },
                  retry_params: { quick },
                  methods: {
                    AccessSecretVersion: {
                      timeout_millis: timeoutMs,
                      retry_codes_name: 'unavailable',
                      retry_params_name: 'quick',
                    },
                  },
                },
              },
            },
          }),
    });
    this._clients.push(client);
    return client;
  }

  /** `AddSecretVersion`: a new version, the `latest` from then on. */
  put(project: string, secret: string, value: string): this {
    const key = `${project}/${secret}`;
    const data = new TextEncoder().encode(value);
    this._secrets.set(key, [...(this._secrets.get(key) ?? []), { data, state: 'ENABLED' }]);
    return this;
  }

  /** `DisableSecretVersion`, `EnableSecretVersion` or `DestroySecretVersion` on the latest one. */
  set(project: string, secret: string, state: GcpVersion['state']): this {
    const latest = this._secrets.get(`${project}/${secret}`)?.at(-1);
    if (latest !== undefined) {
      latest.state = state;
    }
    return this;
  }

  /** The service account loses `secretmanager.versions.access` on the secret. */
  deny(project: string, secret: string): this {
    this._denied.add(`${project}/${secret}`);
    return this;
  }

  /** The service account has the permission again. */
  allow(project: string, secret: string): this {
    this._denied.delete(`${project}/${secret}`);
    return this;
  }

  private _access(
    name: string,
  ): { code: status; details: string } | { name: string; payload: { data: Uint8Array } } {
    const [, project = '', secret = '', asked = ''] =
      /^projects\/([^/]+)\/secrets\/([^/]+)\/versions\/([^/]+)$/.exec(name) ?? [];
    const key = `${project}/${secret}`;
    const path = `projects/${project === PROJECT ? PROJECT_NUMBER : project}/secrets/${secret}`;
    if (this._denied.has(key)) {
      return {
        code: status.PERMISSION_DENIED,
        details: `Permission 'secretmanager.versions.access' denied for resource '${name}' (or it may not exist).`,
      };
    }
    const versions = this._secrets.get(key);
    if (versions === undefined) {
      return { code: status.NOT_FOUND, details: `Secret [${path}] not found or has no versions.` };
    }
    const number = asked === 'latest' ? versions.length : Number(asked);
    const version = versions[number - 1];
    if (version === undefined) {
      return {
        code: status.NOT_FOUND,
        details: `Secret Version [${path}/versions/${asked}] not found.`,
      };
    }
    if (version.state !== 'ENABLED') {
      return {
        code: status.FAILED_PRECONDITION,
        details: `Secret Version [${path}/versions/${String(number)}] is in ${version.state} state.`,
      };
    }
    return { name: `${path}/versions/${String(number)}`, payload: { data: version.data } };
  }
}

/** A port of this machine that nothing listens on. */
function closedPort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

function use(store: GoogleSecretStore, secret: string): void {
  config.load({ sources: [testTool.source({}, 'env')] });
  secretSources.use({ store, secrets: { 'config.test.gcp-db': { password: secret } } });
}

function warnings(lines: readonly LogRecord[]): number {
  return lines.filter((l) => l.logger === 'leyyo.config.SecretSources' && l.level === 'warn')
    .length;
}

describe('GoogleSecretStore', () => {
  let gcp: SecretManagerMemory | undefined;

  afterEach(async () => {
    await gcp?.stop();
    gcp = undefined;
    secretSources.$testReset();
    configChanges.$testReset();
    config.$testReset();
    logger.$testReset();
  });

  test('[app-t244] reads the latest version by id or a pinned one by name, with its version name, fills a secret field and takes a new version as a rotation (acc: no real account yet)', async () => {
    const records = logger.$testCapture();
    gcp = await new SecretManagerMemory().start();
    gcp.put(PROJECT, 'db', 'p-1').put('other', 'key', 'k-1').put('other', 'key', 'k-2');
    const store = new GoogleSecretStore({ client: gcp.client(), project: PROJECT });
    assert.equal(store.name, 'gcp-secret-manager');
    testMatch.same(await store.read('db'), {
      value: 'p-1',
      version: `projects/${PROJECT_NUMBER}/secrets/db/versions/1`,
    });
    testMatch.same(await store.read('projects/other/secrets/key'), {
      value: 'k-2',
      version: 'projects/other/secrets/key/versions/2',
    });
    testMatch.like(await store.read('projects/other/secrets/key/versions/1'), { value: 'k-1' });
    testMatch.same(gcp.asked, [
      'projects/shop/secrets/db/versions/latest',
      'projects/other/secrets/key/versions/latest',
      'projects/other/secrets/key/versions/1',
    ]);

    use(new GoogleSecretStore({ client: gcp.client(), project: PROJECT, name: 'gcp-eu' }), 'db');
    await configChanges.loadRemote();
    assert.equal(config.get(DbConfig).password, 'p-1');
    testMatch.same(await secretSources.refresh(), []);
    gcp.put(PROJECT, 'db', 'p-2');
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-2');
    testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
      actor: 'gcp-eu',
      reason: 'rotation',
    });
    // An answer without a payload, which only the types of the SDK allow, is no secret.
    const empty = new GoogleSecretStore({
      client: { accessSecretVersion: () => Promise.resolve([{ name: 'n', payload: null }]) },
      project: PROJECT,
    } as never);
    const error = await testTool.rejectionOf(empty.read('empty'));
    assert.ok(error instanceof SecretReadError);
    testMatch.like(error.params, { store: 'gcp-secret-manager', secretName: 'empty' });
  });

  test('[app-t278] a secret or a version that is not there, a disabled or a destroyed version and a refused account are the gRPC errors of the SDK, never an empty secret', async () => {
    gcp = await new SecretManagerMemory().start();
    gcp
      .put(PROJECT, 'db', 'p-1')
      .put(PROJECT, 'off', 'o-1')
      .put(PROJECT, 'burnt', 'b-1')
      .put(PROJECT, 'closed', 'c-1')
      .set(PROJECT, 'off', 'DISABLED')
      .set(PROJECT, 'burnt', 'DESTROYED')
      .deny(PROJECT, 'closed');
    const store = new GoogleSecretStore({ client: gcp.client(), project: PROJECT });
    for (const [secret, code, said] of [
      ['none', status.NOT_FOUND, /5 NOT_FOUND: Secret \[.+\] not found or has no versions/],
      ['projects/shop/secrets/db/versions/9', status.NOT_FOUND, /5 NOT_FOUND: Secret Version/],
      ['off', status.FAILED_PRECONDITION, /9 FAILED_PRECONDITION: .+ is in DISABLED state/],
      ['burnt', status.FAILED_PRECONDITION, /9 FAILED_PRECONDITION: .+ is in DESTROYED state/],
      ['closed', status.PERMISSION_DENIED, /7 PERMISSION_DENIED: Permission/],
    ] as const) {
      const error = await testTool.rejectionOf(store.read(secret));
      testMatch.like(error, { code }, secret);

      // At the start it is a SecretReadError with the error of the SDK below it; no value.
      use(new GoogleSecretStore({ client: gcp.client(), project: PROJECT }), secret);
      const failed = await testTool.rejectionOf(configChanges.loadRemote());
      assert.match(JSON.stringify(failed), new RegExp(SecretReadError.name), secret);
      assert.match(JSON.stringify(failed), said, secret);
      assert.equal(config.get(DbConfig).password, 'none', secret);
      secretSources.$testReset();
      configChanges.$testReset();
      config.$testReset();
    }

    // While running, a disabled latest version or a lost permission keeps the value and is warned
    // about; enabled again it is the version already read, and a new version is a rotation.
    const lines = logger.$testCapture();
    use(store, 'db');
    await configChanges.loadRemote();
    gcp.set(PROJECT, 'db', 'DISABLED');
    testMatch.same(await secretSources.refresh(), []);
    gcp.set(PROJECT, 'db', 'ENABLED').deny(PROJECT, 'db');
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(config.get(DbConfig).password, 'p-1');
    assert.equal(warnings(lines), 2);
    gcp.allow(PROJECT, 'db');
    testMatch.same(await secretSources.refresh(), []);
    gcp.put(PROJECT, 'db', 'p-2');
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-2');
  });

  test('[app-t279] a service that cannot be reached is tried again by the SDK until the time limit of the call, then DEADLINE_EXCEEDED naming UNAVAILABLE; a SecretReadError at the start, a kept value while running', async () => {
    gcp = await new SecretManagerMemory().start();
    gcp.put(PROJECT, 'db', 'p-1');
    // The SDK retries UNAVAILABLE for 60 s by default, 2 s apart at first; the client of the test
    // retries sooner and gives up after 300 ms.
    const away = gcp.client(await closedPort(), 300);
    const startedAt = Date.now();
    const unreachable = await testTool.rejectionOf(
      new GoogleSecretStore({ client: away, project: PROJECT }).read('db'),
    );
    testMatch.like(unreachable, { code: status.DEADLINE_EXCEEDED });
    assert.match((unreachable as { message: string }).message, /14 UNAVAILABLE/);
    assert.ok(Date.now() - startedAt < 3000);
    use(new GoogleSecretStore({ client: away, project: PROJECT }), 'db');
    const error = await testTool.rejectionOf(configChanges.loadRemote());
    assert.match(JSON.stringify(error), new RegExp(SecretReadError.name));
    assert.match(JSON.stringify(error), /14 UNAVAILABLE/);
    assert.equal(config.get(DbConfig).password, 'none');
    secretSources.$testReset();
    configChanges.$testReset();
    config.$testReset();

    // The service goes away while the application runs: the value stays; back, it rotates.
    const near = gcp.client();
    let client = near;
    const lines = logger.$testCapture();
    use(
      new GoogleSecretStore({
        client: {
          accessSecretVersion: (request: { name: string }) => client.accessSecretVersion(request),
        },
        project: PROJECT,
      }),
      'db',
    );
    await configChanges.loadRemote();
    gcp.put(PROJECT, 'db', 'p-2');
    client = away;
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(config.get(DbConfig).password, 'p-1');
    assert.equal(warnings(lines), 1);
    client = near;
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-2');
  });

  test('[app-t283] timeoutMs ends the read of a service that cannot be reached, which the SDK would retry for 60 s, with SecretTimeoutError and its call cancelled; a shorter time limit of the clientConfig keeps DEADLINE_EXCEEDED, with timeoutMs 0 it rules alone; a wrong timeoutMs is a developer error', async () => {
    gcp = await new SecretManagerMemory().start();
    gcp.put(PROJECT, 'db', 'p-1');
    const port = await closedPort();
    // The client as an application makes it: the call settings of the SDK, 60 s of retries.
    const away = gcp.client(port);
    const startedAt = Date.now();
    const late = await testTool.rejectionOf(
      new GoogleSecretStore({ client: away, project: PROJECT, timeoutMs: 300 }).read('db'),
    );
    assert.ok(late instanceof SecretTimeoutError);
    testMatch.like(late.params, { store: 'gcp-secret-manager', secretName: 'db', timeoutMs: 300 });
    assert.ok(Date.now() - startedAt < 3000);
    use(new GoogleSecretStore({ client: away, project: PROJECT, timeoutMs: 300 }), 'db');
    const error = JSON.stringify(await testTool.rejectionOf(configChanges.loadRemote()));
    assert.match(error, new RegExp(SecretReadError.name));
    assert.match(error, new RegExp(SecretTimeoutError.name));
    assert.equal(config.get(DbConfig).password, 'none');
    // The clientConfig of the application is not replaced: its shorter limit ends the read with
    // the error of the SDK, within the store's limit and without one.
    const quick = gcp.client(port, 200);
    for (const timeoutMs of [5000, 0]) {
      const own = await testTool.rejectionOf(
        new GoogleSecretStore({ client: quick, project: PROJECT, timeoutMs }).read('db'),
      );
      testMatch.like(own, { code: status.DEADLINE_EXCEEDED }, String(timeoutMs));
    }
    // A service that answers is read as before, within the default limit.
    testMatch.like(
      await new GoogleSecretStore({ client: gcp.client(), project: PROJECT }).read('db'),
      { value: 'p-1' },
    );
    assert.throws(
      () => new GoogleSecretStore({ client: away, project: PROJECT, timeoutMs: Number.NaN }),
      testMatch.error({ code: 'leyyo.config.secrets.invalid-timeout' }),
    );
  });
});
