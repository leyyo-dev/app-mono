import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  BadRequestError,
  Config,
  config,
  ConfigKey,
  Field,
  logger,
  NotFoundError,
  provider,
  Secret,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { configChanges, SecretReadError, secretSources } from '@leyyo/app-config';
import { HttpClient, HttpClientUpstreamError, httpClients } from '@leyyo/http';
import {
  MemoryHttpClientProvider,
  type MemoryHttpClientHandler,
  type MemoryHttpClientReply,
} from '@leyyo/http/testing';
import { VaultSecretStore } from '@leyyo/app-config-vault';

@Config('config.test.VaultDb', { prefix: 'VAULT_TEST_DB', path: 'config.test.vault-db' })
class DbConfig {
  @Field('leyyo.core.PlainText')
  @Secret()
  @ConfigKey()
  password = 'none';
}

afterEach(() => {
  secretSources.$testReset();
  configChanges.$testReset();
  httpClients.$testReset();
  provider.$testClear('http-client');
  config.$testReset();
  logger.$testReset();
});

/** What the server says to a token it does not know. */
const INVALID_TOKEN = '2 errors occurred:\n\t* permission denied\n\t* invalid token\n\n';

/** A version of a secret in memory; `deletedAt` is set by a soft delete. */
interface KvVersion {
  readonly data: Record<string, unknown>;
  deletedAt?: string;
}

/**
 * A KV version 2 engine in memory that answers as Vault 2.2 does (seen on the `ly-vault`
 * container, app-t269 … app-t274): 403 with `errors` for a missing or unknown token, 404 with a
 * route error for a mount that is not there, 404 with no errors for a secret or a version that is
 * not there, 404 with the metadata for a deleted version, 400 for a version that is no number.
 */
class KvMemory {
  readonly asked: string[] = [];
  private readonly _secrets = new Map<string, KvVersion[]>();
  private readonly _mounts = new Set<string>(['secret']);

  readonly handler: MemoryHttpClientHandler = (request) => {
    const url = new URL(request.url);
    this.asked.push(`${url.pathname}${url.search}`);
    const token = request.headers['X-Vault-Token'];
    if (token !== 'root-token') {
      return this._answer(403, {
        errors: [token === undefined ? 'permission denied' : INVALID_TOKEN],
      });
    }
    const route = url.pathname.replace(/^\/v1\//, '');
    const mount = [...this._mounts].find((m) => route.startsWith(`${m}/`));
    if (mount === undefined) {
      return this._answer(404, {
        errors: [`no handler for route "${route}". route entry not found.`],
      });
    }
    const rest = route.slice(mount.length + 1);
    const versions = rest.startsWith('data/')
      ? this._secrets.get(`${mount}:${decodeURIComponent(rest.slice('data/'.length))}`)
      : undefined;
    const asked = url.searchParams.get('version') ?? '0';
    if (!/^-?\d+$/.test(asked)) {
      return this._answer(400, {
        errors: [`Field validation failed: error converting input for field "version"`],
      });
    }
    const number = Number(asked) === 0 ? (versions?.length ?? 0) : Number(asked);
    const version = versions?.[number - 1];
    if (version === undefined) {
      return this._answer(404, { errors: [] });
    }
    const metadata = {
      created_time: '2026-12-23T00:00:00Z',
      custom_metadata: null,
      deletion_time: version.deletedAt ?? '',
      destroyed: false,
      version: number,
    };
    return version.deletedAt === undefined
      ? this._answer(200, { data: { data: version.data, metadata }, mount_type: 'kv' })
      : this._answer(404, { data: { data: null, metadata }, mount_type: '' });
  };

  /** Writes a new version of a secret; the mount is there from then on. */
  put(mount: string, path: string, data: Record<string, unknown>): this {
    const key = `${mount}:${path}`;
    this._mounts.add(mount);
    this._secrets.set(key, [...(this._secrets.get(key) ?? []), { data }]);
    return this;
  }

  /** Deletes the latest version of a secret softly, as `vault kv delete` does. */
  delete(mount: string, path: string): this {
    const latest = this._secrets.get(`${mount}:${path}`)?.at(-1);
    if (latest !== undefined) {
      latest.deletedAt = '2026-12-23T00:00:01Z';
    }
    return this;
  }

  private _answer(status: number, body: Record<string, unknown>): MemoryHttpClientReply {
    return {
      status,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(
        JSON.stringify({ request_id: 'r-1', lease_id: '', renewable: false, ...body }),
      ),
    };
  }
}

function vaultOf(token = 'root-token'): KvMemory {
  const kv = new KvMemory();
  MemoryHttpClientProvider.create().handle(kv.handler).attach();
  new HttpClient({
    name: 'vault',
    baseUrl: 'https://vault.test:8200',
    timeoutMs: 1000,
    ...(token === '' ? {} : { headers: { 'X-Vault-Token': token } }),
  }).attach();
  return kv;
}

describe('VaultSecretStore', () => {
  test('[app-t246] reads a KV version 2 secret as JSON with its version; a pinned version and a nested mount', async () => {
    const kv = vaultOf()
      .put('secret', 'shop/db', { password: 'p-1' })
      .put('secret', 'shop/db', { password: 'p-2' })
      .put('kv/team', 'api', { key: 'k-1' });
    const store = new VaultSecretStore({ client: 'vault' });
    assert.equal(store.name, 'vault');
    testMatch.same(await store.read('shop/db'), { value: '{"password":"p-2"}', version: '2' });
    testMatch.same(await store.read('shop/db?version=1'), {
      value: '{"password":"p-1"}',
      version: '1',
    });
    const team = new VaultSecretStore({ client: 'vault', mount: '/kv/team/', name: 'openbao' });
    testMatch.same(await team.read('api'), { value: '{"key":"k-1"}', version: '1' });
    // A secret, a version and a mount that are not there, and a deleted latest version: 404.
    const none = new VaultSecretStore({ client: 'vault', mount: 'none' });
    kv.put('secret', 'shop/gone', { password: 'p-1' }).delete('secret', 'shop/gone');
    for (const work of [
      () => store.read('shop/none'),
      () => store.read('shop/db?version=9'),
      () => store.read('shop/gone'),
      () => none.read('api'),
    ]) {
      assert.ok((await testTool.rejectionOf(work())) instanceof NotFoundError);
    }
    assert.ok(
      (await testTool.rejectionOf(store.read('shop/db?version=x'))) instanceof BadRequestError,
    );
    // Fields that are no texts stay in the JSON of the secret; an encoded segment of the path.
    kv.put('secret', 'shop/a b', { port: 5432, tls: { on: true } });
    testMatch.same(await store.read('shop/a b'), {
      value: '{"port":5432,"tls":{"on":true}}',
      version: '1',
    });
    testMatch.same(kv.asked, [
      '/v1/secret/data/shop/db',
      '/v1/secret/data/shop/db?version=1',
      '/v1/kv/team/data/api',
      '/v1/secret/data/shop/none',
      '/v1/secret/data/shop/db?version=9',
      '/v1/secret/data/shop/gone',
      '/v1/none/data/api',
      '/v1/secret/data/shop/db?version=x',
      '/v1/secret/data/shop/a%20b',
    ]);
  });

  test('[app-t269] a token the server refuses and an answer that is not of KV version 2 are errors of their own, never a secret', async () => {
    for (const token of ['', 'another-token']) {
      vaultOf(token).put('secret', 'shop/db', { password: 'p-1' });
      const refused = await testTool.rejectionOf(
        new VaultSecretStore({ client: 'vault' }).read('shop/db'),
      );
      assert.ok(refused instanceof HttpClientUpstreamError, token);
      assert.equal(refused.params['status'], 403, token);
      assert.equal(JSON.stringify(refused.toJSON()).includes('another-token'), false);
      httpClients.$testReset();
      provider.$testClear('http-client');
    }
    // What a KV version 1 mount answers for a secret named `data/shop/db` with a field `data`:
    // the fields without metadata. It is not read as a version 2 secret.
    MemoryHttpClientProvider.create()
      .handle(() => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify({ data: { data: { password: 'p-1' } } })),
      }))
      .attach();
    new HttpClient({ name: 'vault', baseUrl: 'https://vault.test:8200', timeoutMs: 1000 }).attach();
    const store = new VaultSecretStore({ client: 'vault', mount: 'kv1' });
    const error = await testTool.rejectionOf(store.read('shop/db'));
    assert.ok(error instanceof SecretReadError);
    testMatch.like(error.params, { store: 'vault', secretName: 'shop/db' });
    assert.equal(JSON.stringify(error.toJSON()).includes('p-1'), false);
  });

  test('[app-t247] fills a secret field at the start and takes a new version as a rotation', async () => {
    const records = logger.$testCapture();
    const kv = vaultOf().put('secret', 'shop/db', { password: 'p-1' });
    config.load({ sources: [testTool.source({}, 'env')] });
    secretSources.use({
      store: new VaultSecretStore({ client: 'vault' }),
      secrets: { 'config.test.vault-db': { password: 'shop/db#password' } },
    });
    await configChanges.loadRemote();
    assert.equal(config.get(DbConfig).password, 'p-1');
    kv.put('secret', 'shop/db', { password: 'p-2' });
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-2');
    testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
      actor: 'vault',
      reason: 'rotation',
    });
    // A secret deleted on the server keeps its value; written again, it is a rotation.
    kv.delete('secret', 'shop/db');
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(config.get(DbConfig).password, 'p-2');
    kv.put('secret', 'shop/db', { password: 'p-3' });
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, 'p-3');

    secretSources.$testReset();
    configChanges.$testReset();
    secretSources.use({
      store: new VaultSecretStore({ client: 'vault', name: 'missing' }),
      secrets: { 'config.test.vault-db': { password: 'shop/none#password' } },
    });
    const error = await testTool.rejectionOf(configChanges.loadRemote());
    assert.match(JSON.stringify(error), new RegExp(SecretReadError.name));
  });
});
