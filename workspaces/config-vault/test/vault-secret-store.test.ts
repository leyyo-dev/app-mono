import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, ConfigKey, Field, logger, provider, Secret } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { configChanges, SecretReadError, secretSources } from '@leyyo/app-config';
import { HttpClient, httpClients } from '@leyyo/http';
import { MemoryHttpClientProvider, type MemoryHttpClientHandler } from '@leyyo/http/testing';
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

/** A KV version 2 engine in memory: the secrets by mount and path, each with its versions. */
class KvMemory {
  readonly asked: string[] = [];
  private readonly _secrets = new Map<string, Record<string, string>[]>();

  readonly handler: MemoryHttpClientHandler = (request) => {
    const url = new URL(request.url);
    this.asked.push(`${url.pathname}${url.search}`);
    const match = /^\/v1\/(.+)\/data\/(.+)$/.exec(url.pathname);
    const versions =
      match === null ? undefined : this._secrets.get(`${match[1] ?? ''}:${match[2] ?? ''}`);
    if (request.headers['X-Vault-Token'] !== 'root-token' || versions === undefined) {
      return {
        status: request.headers['X-Vault-Token'] === undefined ? 403 : 404,
        headers: {},
        body: new Uint8Array(),
      };
    }
    const asked = Number(url.searchParams.get('version') ?? versions.length);
    const body = { data: { data: versions[asked - 1], metadata: { version: asked } } };
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify(body)),
    };
  };

  /** Writes a new version of a secret. */
  put(mount: string, path: string, data: Record<string, string>): this {
    const key = `${mount}:${path}`;
    this._secrets.set(key, [...(this._secrets.get(key) ?? []), data]);
    return this;
  }
}

function vaultOf(): KvMemory {
  const kv = new KvMemory();
  MemoryHttpClientProvider.create().handle(kv.handler).attach();
  new HttpClient({
    name: 'vault',
    baseUrl: 'https://vault.test:8200',
    timeoutMs: 1000,
    headers: { 'X-Vault-Token': 'root-token' },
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
    assert.ok((await testTool.rejectionOf(store.read('shop/none'))) !== undefined);
    testMatch.same(kv.asked, [
      '/v1/secret/data/shop/db',
      '/v1/secret/data/shop/db?version=1',
      '/v1/kv/team/data/api',
      '/v1/secret/data/shop/none',
    ]);
  });

  test('[app-t247] fills a secret field at the start and takes a new version as a rotation', async () => {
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
    testMatch.like(configChanges.audit.at(-1), { actor: 'vault', reason: 'rotation' });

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
