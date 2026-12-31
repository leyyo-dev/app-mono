import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type Server, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { Config, config, ConfigKey, Field, logger, type LogRecord, Secret } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  configChanges,
  SecretReadError,
  secretSources,
  SecretTimeoutError,
} from '@leyyo/app-config';
import {
  InvalidRequestException,
  ResourceNotFoundException,
  SecretsManagerServiceException,
} from '@aws-sdk/client-secrets-manager';
import { AwsSecretStore, SecretsManagerClient } from '@leyyo/app-config-aws';

@Config('config.test.AwsDb', { prefix: 'AWS_TEST_DB', path: 'config.test.aws-db' })
class DbConfig {
  @Field('leyyo.core.PlainText')
  @Secret()
  @ConfigKey()
  password = 'none';
}

afterEach(() => {
  secretSources.$testReset();
  configChanges.$testReset();
  config.$testReset();
  logger.$testReset();
});

/** The access key the fake knows, and the secret key that never leaves the client. */
const ACCESS_KEY_ID = 'AKIDEXAMPLE';
const SECRET_ACCESS_KEY = 'test-only-secret-access-key';

/** A version of a secret in memory, with its staging labels. */
interface AwsVersion {
  readonly id: string;
  readonly value: string | Uint8Array;
  stages: string[];
}

/** The request the SDK hands to its HTTP handler, the part the fake reads. */
interface AwsRequest {
  readonly headers: Record<string, string>;
  readonly body?: unknown;
}

/** What the fake answers with: the response of the SDK's HTTP handler. */
interface AwsResponse {
  readonly response: {
    readonly statusCode: number;
    readonly headers: Record<string, string>;
    readonly body: Readable;
  };
}

/**
 * AWS Secrets Manager in memory, behind the HTTP handler of the real SDK client, so the SDK itself
 * turns each answer into what an application sees. It answers `GetSecretValue` over the AWS JSON
 * 1.1 protocol as the API reference of Secrets Manager and the error classes of the SDK
 * (`models/errors.d.ts`) say: 400 with `__type` for a secret or a staging label that is not there
 * (`ResourceNotFoundException`), a secret marked for deletion (`InvalidRequestException`), a caller
 * without `secretsmanager:GetSecretValue` (`AccessDeniedException`) and an access key the account
 * does not know (`UnrecognizedClientException`). Not checked against a real account (app-13).
 */
class SecretsManagerMemory {
  /** The input of every call, as the server got it. */
  readonly sent: Record<string, unknown>[] = [];
  private readonly _secrets = new Map<string, AwsVersion[]>();
  private readonly _deleted = new Set<string>();
  private readonly _denied = new Set<string>();
  private _count = 0;

  /** The HTTP handler given to the SDK client as its `requestHandler`. */
  readonly handler = {
    handle: (request: AwsRequest): Promise<AwsResponse> => Promise.resolve(this._handle(request)),
    updateHttpClientConfig: (): void => undefined,
    httpHandlerConfigs: (): Record<string, never> => ({}),
  };

  /** A client of the real SDK that talks to this memory. */
  client(accessKeyId = ACCESS_KEY_ID): SecretsManagerClient {
    return new SecretsManagerClient({
      region: 'eu-west-1',
      maxAttempts: 3,
      credentials: { accessKeyId, secretAccessKey: SECRET_ACCESS_KEY },
      requestHandler: this.handler,
    });
  }

  /** `PutSecretValue`: a new version takes the label; `AWSCURRENT` leaves `AWSPREVIOUS` behind. */
  put(name: string, value: string | Uint8Array, stage = 'AWSCURRENT'): this {
    const versions = this._secrets.get(name) ?? [];
    for (const version of versions) {
      const isCurrent = version.stages.includes('AWSCURRENT');
      version.stages = version.stages.filter((s) => s !== stage && s !== 'AWSPREVIOUS');
      if (stage === 'AWSCURRENT' && isCurrent) {
        version.stages.push('AWSPREVIOUS');
      }
    }
    this._count += 1;
    const id = `00000000-0000-4000-8000-${String(this._count).padStart(12, '0')}`;
    this._secrets.set(name, [...versions, { id, value, stages: [stage] }]);
    return this;
  }

  /** `DeleteSecret` with a recovery window: the secret is marked for deletion. */
  delete(name: string): this {
    this._deleted.add(name);
    return this;
  }

  /** `RestoreSecret`. */
  restore(name: string): this {
    this._deleted.delete(name);
    return this;
  }

  /** The policy of the caller no longer allows `secretsmanager:GetSecretValue` on the secret. */
  deny(name: string): this {
    this._denied.add(name);
    return this;
  }

  private _handle(request: AwsRequest): AwsResponse {
    assert.equal(request.headers['x-amz-target'], 'secretsmanager.GetSecretValue');
    const body = request.body;
    const text = typeof body === 'string' ? body : new TextDecoder().decode(body as Uint8Array);
    const input = JSON.parse(text) as { SecretId?: string; VersionStage?: string };
    this.sent.push(input);
    const name = input.SecretId ?? '';
    if (!(request.headers['authorization'] ?? '').includes(`Credential=${ACCESS_KEY_ID}/`)) {
      return this._answer(400, {
        __type: 'UnrecognizedClientException',
        message: 'The security token included in the request is invalid.',
      });
    }
    if (this._denied.has(name)) {
      return this._answer(400, {
        __type: 'AccessDeniedException',
        Message: `User: arn:aws:iam::123456789012:user/shop is not authorized to perform: secretsmanager:GetSecretValue on resource: ${name} because no identity-based policy allows the secretsmanager:GetSecretValue action`,
      });
    }
    const versions = this._secrets.get(name);
    if (versions === undefined) {
      return this._answer(400, {
        __type: 'ResourceNotFoundException',
        Message: "Secrets Manager can't find the specified secret.",
      });
    }
    if (this._deleted.has(name)) {
      return this._answer(400, {
        __type: 'InvalidRequestException',
        Message:
          "You can't perform this operation on the secret because it was marked for deletion.",
      });
    }
    const stage = input.VersionStage ?? 'AWSCURRENT';
    const version = versions.find((v) => v.stages.includes(stage));
    if (version === undefined) {
      return this._answer(400, {
        __type: 'ResourceNotFoundException',
        Message: `Secrets Manager can't find the specified secret value for staging label: ${stage}`,
      });
    }
    return this._answer(200, {
      ARN: `arn:aws:secretsmanager:eu-west-1:123456789012:secret:${name}-AbCdEf`,
      CreatedDate: 1_797_984_000,
      Name: name,
      ...(typeof version.value === 'string'
        ? { SecretString: version.value }
        : { SecretBinary: Buffer.from(version.value).toString('base64') }),
      VersionId: version.id,
      VersionStages: version.stages,
    });
  }

  private _answer(statusCode: number, body: Record<string, unknown>): AwsResponse {
    return {
      response: {
        statusCode,
        headers: {
          'content-type': 'application/x-amz-json-1.1',
          'x-amzn-requestid': '11111111-2222-4333-8444-555555555555',
        },
        body: Readable.from([Buffer.from(JSON.stringify(body))]),
      },
    };
  }
}

/**
 * A server of this machine that takes every connection and never answers it; `closed` counts the
 * connections its clients gave up.
 */
class SilentServer {
  closed = 0;
  private readonly _sockets = new Set<Socket>();
  private readonly _server: Server = createServer((socket) => {
    this._sockets.add(socket);
    // Read and dropped: a socket that is not read never tells that its client left.
    socket.resume();
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.closed += 1;
      this._sockets.delete(socket);
    });
  });

  /** Listens on a free port and gives it. */
  listen(): Promise<number> {
    return new Promise((resolve) => {
      this._server.listen(0, '127.0.0.1', () => {
        const address = this._server.address();
        resolve(typeof address === 'object' && address !== null ? address.port : 0);
      });
    });
  }

  /** Drops the connections and stops listening. */
  stop(): Promise<void> {
    this._sockets.forEach((s) => s.destroy());
    return new Promise((resolve) => {
      this._server.close(() => {
        resolve();
      });
    });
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

function use(store: AwsSecretStore, secret: string): void {
  config.load({ sources: [testTool.source({}, 'env')] });
  secretSources.use({ store, secrets: { 'config.test.aws-db': { password: secret } } });
}

function warnings(lines: readonly LogRecord[]): number {
  return lines.filter((l) => l.logger === 'leyyo.config.SecretSources' && l.level === 'warn')
    .length;
}

describe('AwsSecretStore', () => {
  test('[app-t243] reads SecretString or SecretBinary with its VersionId, fills a secret field and takes a new version as a rotation (acc: no real account yet)', async () => {
    const records = logger.$testCapture();
    const aws = new SecretsManagerMemory()
      .put('prod/db', '{"password":"p-1"}')
      .put('prod/db', '{"password":"p-next"}', 'AWSPENDING')
      .put('prod/bin', new TextEncoder().encode('bytes'));
    const client = aws.client();
    const store = new AwsSecretStore({ client });
    assert.equal(store.name, 'aws-secrets-manager');
    testMatch.same(await store.read('prod/db'), {
      value: '{"password":"p-1"}',
      version: '00000000-0000-4000-8000-000000000001',
    });
    testMatch.like(await store.read('prod/bin'), { value: 'bytes' });
    const pending = new AwsSecretStore({ client, versionStage: 'AWSPENDING' });
    testMatch.like(await pending.read('prod/db'), { value: '{"password":"p-next"}' });
    testMatch.same(aws.sent, [
      { SecretId: 'prod/db' },
      { SecretId: 'prod/bin' },
      { SecretId: 'prod/db', VersionStage: 'AWSPENDING' },
    ]);

    use(new AwsSecretStore({ client, name: 'aws-eu' }), 'prod/db#password');
    await configChanges.loadRemote();
    assert.equal(config.get(DbConfig).password, 'p-1');
    testMatch.same(await secretSources.refresh(), []);
    // The rotation moves AWSCURRENT to a new version: the next refresh applies it.
    aws.put('prod/db', '{"password":"p-2"}');
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-2');
    testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
      actor: 'aws-eu',
      reason: 'rotation',
    });
    // An answer with neither field, which only the types of the SDK allow, is no secret.
    const empty = new AwsSecretStore({ client: { send: () => Promise.resolve({}) } });
    const error = await testTool.rejectionOf(empty.read('prod/empty'));
    assert.ok(error instanceof SecretReadError);
    testMatch.like(error.params, { store: 'aws-secrets-manager', secretName: 'prod/empty' });
  });

  test('[app-t276] a secret or a label that is not there, a secret marked for deletion, a refused caller and an unknown access key are the errors of the SDK, never an empty secret', async () => {
    const aws = new SecretsManagerMemory()
      .put('prod/db', '{"password":"p-1"}')
      .put('prod/gone', 'g-1')
      .put('prod/closed', 'c-1')
      .delete('prod/gone')
      .deny('prod/closed');
    const store = new AwsSecretStore({ client: aws.client() });
    const missing = await testTool.rejectionOf(store.read('prod/none'));
    assert.ok(missing instanceof ResourceNotFoundException);
    testMatch.like(missing, { $fault: 'client', $metadata: { httpStatusCode: 400, attempts: 1 } });
    const pending = new AwsSecretStore({ client: aws.client(), versionStage: 'AWSPENDING' });
    assert.ok(
      (await testTool.rejectionOf(pending.read('prod/db'))) instanceof ResourceNotFoundException,
    );
    assert.ok(
      (await testTool.rejectionOf(store.read('prod/gone'))) instanceof InvalidRequestException,
    );
    // The two below have no class of their own in the SDK: they are told by their name.
    const denied = await testTool.rejectionOf(store.read('prod/closed'));
    assert.ok(denied instanceof SecretsManagerServiceException);
    assert.equal(denied.name, 'AccessDeniedException');
    const stranger = new AwsSecretStore({ client: aws.client('AKIDUNKNOWN') });
    const unknown = await testTool.rejectionOf(stranger.read('prod/db'));
    assert.ok(unknown instanceof SecretsManagerServiceException);
    assert.equal(unknown.name, 'UnrecognizedClientException');

    // At the start each of them is a SecretReadError with the SDK's error below it; no value.
    for (const [cause, secret, client] of [
      ['ResourceNotFoundException', 'prod/none', aws.client()],
      ['InvalidRequestException', 'prod/gone', aws.client()],
      ['AccessDeniedException', 'prod/closed', aws.client()],
      ['UnrecognizedClientException', 'prod/db', aws.client('AKIDUNKNOWN')],
    ] as const) {
      use(new AwsSecretStore({ client }), secret);
      const error = await testTool.rejectionOf(configChanges.loadRemote());
      const text = JSON.stringify(error);
      assert.match(text, new RegExp(SecretReadError.name), cause);
      assert.match(text, new RegExp(cause), cause);
      assert.equal(text.includes(SECRET_ACCESS_KEY), false, cause);
      assert.equal(config.get(DbConfig).password, 'none', cause);
      secretSources.$testReset();
      configChanges.$testReset();
      config.$testReset();
    }

    // While running, a secret marked for deletion or refused keeps its value and is warned about;
    // restored with a new version, it is a rotation.
    const lines = logger.$testCapture();
    use(store, 'prod/db#password');
    await configChanges.loadRemote();
    aws.delete('prod/db');
    testMatch.same(await secretSources.refresh(), []);
    aws.restore('prod/db').deny('prod/db');
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(config.get(DbConfig).password, 'p-1');
    assert.equal(warnings(lines), 2);
    assert.equal(JSON.stringify(lines).includes(SECRET_ACCESS_KEY), false);
  });

  test('[app-t277] an endpoint that cannot be reached is the network error of the SDK after its attempts; a SecretReadError at the start, a kept value while running', async () => {
    const aws = new SecretsManagerMemory().put('prod/db', '{"password":"p-1"}');
    const away = new SecretsManagerClient({
      region: 'eu-west-1',
      maxAttempts: 3,
      endpoint: `http://127.0.0.1:${String(await closedPort())}`,
      credentials: { accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY },
    });
    const unreachable = await testTool.rejectionOf(
      new AwsSecretStore({ client: away }).read('prod/db'),
    );
    // No class of the SDK: the error of Node with the attempts the SDK made (3 is its default;
    // said here, so AWS_MAX_ATTEMPTS of the machine does not count).
    testMatch.like(unreachable, { code: 'ECONNREFUSED', $metadata: { attempts: 3 } });
    use(new AwsSecretStore({ client: away }), 'prod/db#password');
    const error = await testTool.rejectionOf(configChanges.loadRemote());
    assert.match(JSON.stringify(error), new RegExp(SecretReadError.name));
    assert.match(JSON.stringify(error), /ECONNREFUSED/);
    assert.equal(config.get(DbConfig).password, 'none');
    secretSources.$testReset();
    configChanges.$testReset();
    config.$testReset();

    // The service goes away while the application runs: the value stays; back, it rotates.
    let client = aws.client();
    const lines = logger.$testCapture();
    use(
      new AwsSecretStore({ client: { send: (command) => client.send(command) } }),
      'prod/db#password',
    );
    await configChanges.loadRemote();
    aws.put('prod/db', '{"password":"p-2"}');
    client = away;
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(config.get(DbConfig).password, 'p-1');
    assert.equal(warnings(lines), 1);
    client = aws.client();
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-2');
  });

  test('[app-t284] an endpoint that takes the connection and never answers ends the read at timeoutMs with SecretTimeoutError and its call aborted, a SecretReadError at the start; a shorter limit of the client itself keeps the error of the SDK; a wrong timeoutMs is a developer error', async () => {
    const silent = new SilentServer();
    const port = await silent.listen();
    onTestFinished(() => silent.stop());
    const options = {
      region: 'eu-west-1',
      maxAttempts: 3,
      endpoint: `http://127.0.0.1:${String(port)}`,
      credentials: { accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY },
    };
    // The client as an application makes it: no connection and no request timeout of its own.
    const client = new SecretsManagerClient(options);
    const startedAt = Date.now();
    const late = await testTool.rejectionOf(
      new AwsSecretStore({ client, timeoutMs: 300 }).read('prod/db'),
    );
    assert.ok(late instanceof SecretTimeoutError);
    testMatch.like(late.params, {
      store: 'aws-secrets-manager',
      secretName: 'prod/db',
      timeoutMs: 300,
    });
    assert.ok(Date.now() - startedAt < 3000);
    // The SDK was told: it gave its connection up instead of waiting on.
    await vi.waitFor(() => {
      assert.ok(silent.closed >= 1);
    });
    use(new AwsSecretStore({ client, timeoutMs: 300 }), 'prod/db#password');
    const error = JSON.stringify(await testTool.rejectionOf(configChanges.loadRemote()));
    assert.match(error, new RegExp(SecretReadError.name));
    assert.match(error, new RegExp(SecretTimeoutError.name));
    assert.equal(config.get(DbConfig).password, 'none');
    // A client with a request timeout of its own, shorter than the store's: its error stays.
    // (`requestTimeout` alone only warns in the SDK; `throwOnRequestTimeout` makes it end the try.)
    const quick = new SecretsManagerClient({
      ...options,
      requestHandler: { requestTimeout: 100, throwOnRequestTimeout: true },
    });
    const own = await testTool.rejectionOf(
      new AwsSecretStore({ client: quick, timeoutMs: 5000 }).read('prod/db'),
    );
    testMatch.like(own, { name: 'TimeoutError', $metadata: { attempts: 3 } });
    // Without a limit of the store the client's alone ends the read.
    testMatch.like(
      await testTool.rejectionOf(new AwsSecretStore({ client: quick, timeoutMs: 0 }).read('p')),
      { name: 'TimeoutError' },
    );
    assert.throws(
      () => new AwsSecretStore({ client, timeoutMs: -1 }),
      testMatch.error({ code: 'leyyo.config.secrets.invalid-timeout' }),
    );
  });
});
