import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type Server, type Socket } from 'node:net';
import { Config, config, ConfigKey, Field, logger, type LogRecord, Secret } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  configChanges,
  SecretReadError,
  secretSources,
  SecretTimeoutError,
} from '@leyyo/app-config';
import type { SecretClientOptions } from '@azure/keyvault-secrets';
import { AzureSecretStore, SecretClient } from '@leyyo/app-config-azure';

@Config('config.test.AzureDb', { prefix: 'AZURE_TEST_DB', path: 'config.test.azure-db' })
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

/** The address of the vault in memory, and the token its tenant gives the application. */
const VAULT_URL = 'https://shop.vault.azure.net';
const TOKEN = 'test-only-bearer-token';
const TENANT = '11111111-2222-4333-8444-555555555555';

/** A version of a secret in memory. */
interface VaultVersion {
  readonly id: string;
  readonly value: string;
  isEnabled: boolean;
}

/** The HTTP client the SDK is given: the part of `HttpClient` of `@azure/core-rest-pipeline`. */
type VaultHttpClient = NonNullable<SecretClientOptions['httpClient']>;
type VaultRequest = Parameters<VaultHttpClient['sendRequest']>[0];
type VaultResponse = Awaited<ReturnType<VaultHttpClient['sendRequest']>>;

/** The headers of an answer, as the pipeline of the SDK reads them. */
class VaultHeaders {
  private readonly _values = new Map<string, string>();

  constructor(values: Record<string, string>) {
    for (const [name, value] of Object.entries(values)) {
      this._values.set(name.toLowerCase(), value);
    }
  }

  get(name: string): string | undefined {
    return this._values.get(name.toLowerCase());
  }

  has(name: string): boolean {
    return this._values.has(name.toLowerCase());
  }

  set(name: string, value: string | number | boolean): void {
    this._values.set(name.toLowerCase(), String(value));
  }

  delete(name: string): void {
    this._values.delete(name.toLowerCase());
  }

  toJSON(): Record<string, string> {
    return Object.fromEntries(this._values);
  }

  [Symbol.iterator](): Iterator<[string, string]> {
    return this._values.entries();
  }
}

/**
 * Azure Key Vault in memory, behind the HTTP client of the real SDK client, so the SDK itself
 * turns each answer into what an application sees. It answers `GET /secrets/{name}/{version}` as
 * the REST reference of Key Vault ("Get Secret", the error body `{ error: { code, message,
 * innererror } }`) and the SDK (`RestError` of `@azure/core-rest-pipeline`) say: 401 with a
 * `WWW-Authenticate` challenge for a call without a token (the SDK answers it with one), 404
 * `SecretNotFound` for a secret or a version that is not there or was deleted, 403 `Forbidden`
 * with `SecretDisabled` for a disabled version and with `ForbiddenByRbac` for an identity without
 * the role. Not checked against a real account (app-13).
 */
class KeyVaultMemory {
  /** Every call, as the server got it: the path, and whether it carried the token. */
  readonly asked: string[] = [];
  private readonly _secrets = new Map<string, VaultVersion[]>();
  private readonly _denied = new Set<string>();
  private _count = 0;

  readonly httpClient: VaultHttpClient = {
    sendRequest: (request) => Promise.resolve(this._handle(request)),
  };

  /** A client of the real SDK that talks to this memory. */
  client(): SecretClient {
    const credential = {
      getToken: (): Promise<{ token: string; expiresOnTimestamp: number }> =>
        Promise.resolve({ token: TOKEN, expiresOnTimestamp: Date.now() + 3_600_000 }),
    };
    return new SecretClient(VAULT_URL, credential, {
      httpClient: this.httpClient,
      retryOptions: { maxRetries: 0 },
    });
  }

  /** `Set Secret`: a new version, the latest from then on. */
  put(name: string, value: string): this {
    this._count += 1;
    const id = String(this._count).padStart(32, '0');
    this._secrets.set(name, [...(this._secrets.get(name) ?? []), { id, value, isEnabled: true }]);
    return this;
  }

  /** `Update Secret` with `enabled: false` on the latest version. */
  disable(name: string): this {
    const latest = this._secrets.get(name)?.at(-1);
    if (latest !== undefined) {
      latest.isEnabled = false;
    }
    return this;
  }

  /** `Delete Secret`: gone for readers, also while it can still be recovered. */
  delete(name: string): this {
    this._secrets.delete(name);
    return this;
  }

  /** The identity loses its role on the secret. */
  deny(name: string): this {
    this._denied.add(name);
    return this;
  }

  /** The identity has its role on the secret again. */
  allow(name: string): this {
    this._denied.delete(name);
    return this;
  }

  private _handle(request: VaultRequest): VaultResponse {
    const url = new URL(request.url);
    const authorization = request.headers.get('authorization');
    this.asked.push(`${authorization === undefined ? 'anonymous' : 'bearer'} ${url.pathname}`);
    assert.ok(url.searchParams.has('api-version'));
    if (authorization !== `Bearer ${TOKEN}`) {
      return this._answer(
        request,
        401,
        this._error('Unauthorized', 'AKV10000: Request is missing a Bearer or PoP token.'),
        {
          'www-authenticate': `Bearer authorization="https://login.microsoftonline.com/${TENANT}", resource="https://vault.azure.net"`,
        },
      );
    }
    const [, name = '', id] = /^\/secrets\/([^/]+)\/?([^/]*)$/.exec(url.pathname) ?? [];
    if (this._denied.has(name)) {
      return this._answer(
        request,
        403,
        this._error(
          'Forbidden',
          `Caller is not authorized to perform action on resource.\r\nAction: 'Microsoft.KeyVault/vaults/secrets/getSecret/action'\r\nResource: '/subscriptions/s-1/resourcegroups/shop/providers/microsoft.keyvault/vaults/shop/secrets/${name}'\r\nAssignment: (not found)\r\n`,
          'ForbiddenByRbac',
        ),
      );
    }
    const versions = this._secrets.get(name);
    const version = id === '' ? versions?.at(-1) : versions?.find((v) => v.id === id);
    if (version === undefined) {
      const asked = id === '' ? name : `${name}/${id ?? ''}`;
      return this._answer(
        request,
        404,
        this._error(
          'SecretNotFound',
          `A secret with (name/id) ${asked} was not found in this key vault. If you recently deleted this secret you may be able to recover it using the correct recovery command. For help resolving this issue, please see https://go.microsoft.com/fwlink/?linkid=2125182`,
        ),
      );
    }
    if (!version.isEnabled) {
      return this._answer(
        request,
        403,
        this._error(
          'Forbidden',
          'Operation get is not allowed on a disabled secret.',
          'SecretDisabled',
        ),
      );
    }
    return this._answer(request, 200, {
      value: version.value,
      id: `${VAULT_URL}/secrets/${name}/${version.id}`,
      attributes: {
        enabled: true,
        created: 1_797_984_000,
        updated: 1_797_984_000,
        recoveryLevel: 'Recoverable+Purgeable',
        recoverableDays: 90,
      },
      tags: {},
    });
  }

  private _error(code: string, message: string, inner?: string): Record<string, unknown> {
    return {
      error: { code, message, ...(inner === undefined ? {} : { innererror: { code: inner } }) },
    };
  }

  private _answer(
    request: VaultRequest,
    status: number,
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): VaultResponse {
    return {
      request,
      status,
      headers: new VaultHeaders({ 'content-type': 'application/json; charset=utf-8', ...headers }),
      bodyAsText: JSON.stringify(body),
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

function use(store: AzureSecretStore, secret: string): void {
  config.load({ sources: [testTool.source({}, 'env')] });
  secretSources.use({ store, secrets: { 'config.test.azure-db': { password: secret } } });
}

function warnings(lines: readonly LogRecord[]): number {
  return lines.filter((l) => l.logger === 'leyyo.config.SecretSources' && l.level === 'warn')
    .length;
}

describe('AzureSecretStore', () => {
  test('[app-t245] reads the latest or a pinned version of a secret with its version id, fills a secret field and takes a new version as a rotation (acc: no real account yet)', async () => {
    const records = logger.$testCapture();
    const vault = new KeyVaultMemory().put('db-password', 'p-1').put('db-password', 'p-2');
    const first = '0'.repeat(31) + '1';
    const second = '0'.repeat(31) + '2';
    const store = new AzureSecretStore({ client: vault.client() });
    assert.equal(store.name, 'azure-key-vault');
    testMatch.same(await store.read('db-password'), { value: 'p-2', version: second });
    testMatch.same(await store.read(`db-password/${first}`), { value: 'p-1', version: first });
    // The first call goes without a token; the SDK answers the challenge of the vault once.
    testMatch.same(vault.asked, [
      'anonymous /secrets/db-password/',
      'bearer /secrets/db-password/',
      `bearer /secrets/db-password/${first}`,
    ]);

    use(new AzureSecretStore({ client: vault.client(), name: 'azure-eu' }), 'db-password');
    await configChanges.loadRemote();
    assert.equal(config.get(DbConfig).password, 'p-2');
    testMatch.same(await secretSources.refresh(), []);
    vault.put('db-password', 'p-3');
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-3');
    testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
      actor: 'azure-eu',
      reason: 'rotation',
    });
    // An answer without a value, which only the types of the SDK allow, is no secret.
    const empty = new AzureSecretStore({
      client: { getSecret: () => Promise.resolve({ name: 'empty', properties: {} }) } as never,
    });
    const error = await testTool.rejectionOf(empty.read('empty'));
    assert.ok(error instanceof SecretReadError);
    testMatch.like(error.params, { store: 'azure-key-vault', secretName: 'empty' });
  });

  test('[app-t280] a secret or a version that is not there, a deleted secret, a disabled version and an identity without the role are the RestError of the SDK, never an empty secret', async () => {
    const vault = new KeyVaultMemory()
      .put('db-password', 'p-1')
      .put('gone', 'g-1')
      .put('off', 'o-1')
      .put('closed', 'c-1')
      .delete('gone')
      .disable('off')
      .deny('closed');
    const store = new AzureSecretStore({ client: vault.client() });
    for (const [secret, statusCode, code, inner, said] of [
      ['none', 404, 'SecretNotFound', undefined, /was not found in this key vault/],
      [`db-password/${'f'.repeat(32)}`, 404, 'SecretNotFound', undefined, /was not found/],
      ['gone', 404, 'SecretNotFound', undefined, /was not found/],
      ['off', 403, 'Forbidden', 'SecretDisabled', /not allowed on a disabled secret/],
      ['closed', 403, 'Forbidden', 'ForbiddenByRbac', /not authorized to perform action/],
    ] as const) {
      const error = await testTool.rejectionOf(store.read(secret));
      testMatch.like(error, { name: 'RestError', statusCode, code }, secret);
      const text = JSON.stringify((error as { details?: unknown }).details);
      assert.equal(inner === undefined || text.includes(inner), true, secret);

      // At the start it is a SecretReadError with the error of the SDK below it; no value.
      use(new AzureSecretStore({ client: vault.client() }), secret);
      const failed = await testTool.rejectionOf(configChanges.loadRemote());
      assert.match(JSON.stringify(failed), new RegExp(SecretReadError.name), secret);
      // Every error of the SDK is a RestError by name: its message tells the cases apart.
      assert.match(JSON.stringify(failed), said, secret);
      assert.equal(JSON.stringify(failed).includes(TOKEN), false, secret);
      assert.equal(config.get(DbConfig).password, 'none', secret);
      secretSources.$testReset();
      configChanges.$testReset();
      config.$testReset();
    }

    // While running, a disabled latest version or a lost role keeps the value and is warned
    // about; enabled again by a new version, it is a rotation.
    const lines = logger.$testCapture();
    use(store, 'db-password');
    await configChanges.loadRemote();
    vault.disable('db-password');
    testMatch.same(await secretSources.refresh(), []);
    vault.put('db-password', 'p-2').deny('db-password');
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(config.get(DbConfig).password, 'p-1');
    assert.equal(warnings(lines), 2);
    assert.equal(JSON.stringify(lines).includes(TOKEN), false);
    vault.allow('db-password');
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-2');
  });

  test('[app-t281] a vault that cannot be reached is the RestError of the SDK with the code of Node; a SecretReadError at the start, a kept value while running', async () => {
    const credential = {
      getToken: (): Promise<{ token: string; expiresOnTimestamp: number }> =>
        Promise.resolve({ token: TOKEN, expiresOnTimestamp: Date.now() + 3_600_000 }),
    };
    // The SDK tries three more times by default (about 5 s for a refused connection); once here.
    const away = new SecretClient(`https://127.0.0.1:${String(await closedPort())}`, credential, {
      retryOptions: { maxRetries: 0 },
      disableChallengeResourceVerification: true,
    });
    const unreachable = await testTool.rejectionOf(
      new AzureSecretStore({ client: away }).read('db-password'),
    );
    testMatch.like(unreachable, { name: 'RestError', code: 'ECONNREFUSED' });
    assert.equal((unreachable as { statusCode?: number }).statusCode, undefined);
    use(new AzureSecretStore({ client: away }), 'db-password');
    const error = await testTool.rejectionOf(configChanges.loadRemote());
    assert.match(JSON.stringify(error), new RegExp(SecretReadError.name));
    assert.match(JSON.stringify(error), /ECONNREFUSED/);
    assert.equal(config.get(DbConfig).password, 'none');
    secretSources.$testReset();
    configChanges.$testReset();
    config.$testReset();

    // The vault goes away while the application runs: the value stays; back, it rotates.
    const vault = new KeyVaultMemory().put('db-password', 'p-1');
    let client = vault.client();
    const lines = logger.$testCapture();
    use(
      new AzureSecretStore({
        client: { getSecret: (name, options) => client.getSecret(name, options) },
      }),
      'db-password',
    );
    await configChanges.loadRemote();
    vault.put('db-password', 'p-2');
    client = away;
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(config.get(DbConfig).password, 'p-1');
    assert.equal(warnings(lines), 1);
    client = vault.client();
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-2');
  });

  test('[app-t285] a vault that takes the connection and never answers ends the read at timeoutMs with SecretTimeoutError and its call aborted, a SecretReadError at the start; a wrong timeoutMs is a developer error', async () => {
    const silent = new SilentServer();
    const port = await silent.listen();
    onTestFinished(() => silent.stop());
    const credential = {
      getToken: (): Promise<{ token: string; expiresOnTimestamp: number }> =>
        Promise.resolve({ token: TOKEN, expiresOnTimestamp: Date.now() + 3_600_000 }),
    };
    // The client as an application makes it, with its retries: no request timeout of its own.
    const client = new SecretClient(`https://127.0.0.1:${String(port)}`, credential, {
      disableChallengeResourceVerification: true,
    });
    const startedAt = Date.now();
    const late = await testTool.rejectionOf(
      new AzureSecretStore({ client, timeoutMs: 300 }).read('db-password/7'),
    );
    assert.ok(late instanceof SecretTimeoutError);
    testMatch.like(late.params, {
      store: 'azure-key-vault',
      secretName: 'db-password/7',
      timeoutMs: 300,
    });
    assert.ok(Date.now() - startedAt < 3000);
    // The SDK was told: it gave its connection up instead of waiting on.
    await vi.waitFor(() => {
      assert.ok(silent.closed >= 1);
    });
    use(new AzureSecretStore({ client, timeoutMs: 300 }), 'db-password');
    const error = JSON.stringify(await testTool.rejectionOf(configChanges.loadRemote()));
    assert.match(error, new RegExp(SecretReadError.name));
    assert.match(error, new RegExp(SecretTimeoutError.name));
    assert.equal(config.get(DbConfig).password, 'none');
    assert.throws(
      () => new AzureSecretStore({ client, timeoutMs: 1.5 }),
      testMatch.error({ code: 'leyyo.config.secrets.invalid-timeout' }),
    );
  });
});
