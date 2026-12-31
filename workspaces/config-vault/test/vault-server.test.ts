import { afterAll, afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import {
  BadRequestError,
  Config,
  config,
  ConfigKey,
  Field,
  logger,
  NotFoundError,
  provider as providers,
  Secret,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  configChanges,
  SecretFormatError,
  SecretReadError,
  secretSources,
} from '@leyyo/app-config';
import {
  HttpClient,
  HttpClientNetworkError,
  HttpClientUpstreamError,
  httpClients,
} from '@leyyo/http';
import { FetchProvider } from '@leyyo/http-fetch';
import { VaultSecretStore } from '@leyyo/app-config-vault';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real Vault (or OpenBao) when APP_VAULT_URL and APP_VAULT_TOKEN are set (keys of
// the tests only: the address of the server and a token that may write secrets, enable mounts and
// make policies and tokens; the root token of the ly-vault container of leyyo/docker-compose
// does, with a KV version 2 engine at `secret`); skipped otherwise. Each test writes secrets under
// a path of the run, and the run deletes its secrets, mounts, policies and tokens at its end, so
// a shared server is fine.
const live = testTool.envOf('APP_VAULT');
const liveUrl = live['url'];
const liveToken = live['token'];
const RUN = `app-t${String(process.pid)}-${randomBytes(3).toString('hex')}`;
/** What the run made on the server, removed at its end. */
const made = {
  secrets: new Set<string>(),
  mounts: new Set<string>(),
  policies: new Set<string>(),
  tokens: new Set<string>(),
};

@Config('config.test.VaultLiveDb', { prefix: 'VAULT_LIVE_DB', path: 'config.test.vault-live-db' })
class DbConfig {
  @Field('leyyo.core.PlainText')
  @Secret()
  @ConfigKey()
  password = 'none';
}

/** An answer of the HTTP API. */
interface VaultAnswer {
  readonly status: number;
  readonly auth: Record<string, unknown>;
}

/** One call of the HTTP API as the operator of the server, apart from the store's client. */
async function vault(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
): Promise<VaultAnswer> {
  const response = await fetch(`${liveUrl ?? ''}/v1/${path}`, {
    method,
    headers: { 'X-Vault-Token': liveToken ?? '', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const answer = (text === '' ? {} : JSON.parse(text)) as { auth?: Record<string, unknown> | null };
  return { status: response.status, auth: answer.auth ?? {} };
}

/** Writes a new version of a secret of the run (`{mount}/data/{RUN}/{name}`); gives its path. */
async function put(name: string, data: Record<string, unknown>, mount = 'secret'): Promise<string> {
  const path = `${RUN}/${name}`;
  const reply = await vault('POST', `${mount}/data/${encodeURI(path)}`, { data });
  assert.equal(reply.status, 200, name);
  made.secrets.add(`${mount}/metadata/${encodeURI(path)}`);
  return path;
}

/** Enables a KV engine of the run at `{RUN}-{suffix}`; gives the mount. */
async function mountOf(suffix: string, version: 1 | 2): Promise<string> {
  const mount = `${RUN}-${suffix}`;
  const reply = await vault('POST', `sys/mounts/${mount}`, {
    type: 'kv',
    options: { version: String(version) },
  });
  assert.equal(reply.status, 204, mount);
  made.mounts.add(mount);
  return mount;
}

/** Makes a token that may only read the secrets under `{RUN}/{folder}/`. */
async function tokenOf(folder: string): Promise<string> {
  const policy = `${RUN}-${folder}`;
  const made1 = await vault('PUT', `sys/policies/acl/${policy}`, {
    policy: `path "secret/data/${RUN}/${folder}/*" { capabilities = ["read"] }`,
  });
  assert.equal(made1.status, 204);
  made.policies.add(policy);
  const reply = await vault('POST', 'auth/token/create', {
    policies: [policy],
    no_default_policy: true,
    ttl: '10m',
  });
  assert.equal(reply.status, 200);
  const token = reply.auth['client_token'];
  assert.ok(typeof token === 'string');
  made.tokens.add(token);
  return token;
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

/** Lets go of the HTTP client, so a test can attach another one. */
function detach(): void {
  httpClients.$testReset();
  providers.$testClear('http-client');
}

/**
 * Attaches the HTTP client `vault` of the store: the fetch provider, the address and the token
 * (`''` for a client that sends none).
 */
function attach(token = liveToken, baseUrl = liveUrl): void {
  detach();
  FetchProvider.create().client({ timeoutMs: 10_000 }).attach();
  new HttpClient({
    name: 'vault',
    baseUrl: baseUrl ?? '',
    timeoutMs: 10_000,
    ...(token === undefined || token === '' ? {} : { headers: { 'X-Vault-Token': token } }),
  }).attach();
}

/** Whether an error, with its causes, names a token of the run or the server's. */
function hasToken(error: unknown): boolean {
  const text = JSON.stringify(error);
  return [liveToken ?? '', ...made.tokens].some((t) => t !== '' && text.includes(t));
}

/** Uses the store for the password of `DbConfig`, as an application does at its start. */
function use(secret: string, name = 'vault'): void {
  config.load({ sources: [testTool.source({}, 'env')] });
  secretSources.use({
    store: new VaultSecretStore({ client: 'vault', name }),
    secrets: { 'config.test.vault-live-db': { password: secret } },
  });
}

afterEach(() => {
  secretSources.$testReset();
  configChanges.$testReset();
  detach();
  config.$testReset();
  logger.$testReset();
});

afterAll(async () => {
  if (liveUrl === undefined || liveToken === undefined) {
    return;
  }
  for (const token of made.tokens) {
    await vault('POST', 'auth/token/revoke', { token });
  }
  for (const policy of made.policies) {
    await vault('DELETE', `sys/policies/acl/${policy}`);
  }
  for (const secret of made.secrets) {
    await vault('DELETE', secret);
  }
  for (const mount of made.mounts) {
    await vault('DELETE', `sys/mounts/${mount}`);
  }
});

describe.skipIf(liveUrl === undefined || liveToken === undefined)(
  'VaultSecretStore on a real server',
  { timeout: 60_000 },
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/app-config-vault',
      target: 'HashiCorp Vault 2.2 (hashicorp/vault:2.2)',
      kind: 'container',
    });

    test('[app-t270] reads a real KV version 2 secret as JSON with its version: the latest, a pinned one, a nested mount, an encoded path, fields that are no texts and a secret without fields', async () => {
      attach();
      const store = new VaultSecretStore({ client: 'vault' });
      const db = await put('shop/db', { username: 'shop', password: 'p-1' });
      testMatch.same(await store.read(db), {
        value: '{"password":"p-1","username":"shop"}',
        version: '1',
      });
      await put('shop/db', { password: 'p-2' });
      testMatch.same(await store.read(db), { value: '{"password":"p-2"}', version: '2' });
      testMatch.same(await store.read(`${db}?version=1`), {
        value: '{"password":"p-1","username":"shop"}',
        version: '1',
      });
      // Slashes around the path and the mount are dropped; a segment is encoded.
      testMatch.same(await store.read(`/${db}/`), { value: '{"password":"p-2"}', version: '2' });
      const spaced = await put('shop/a b+c', { key: 'k-1' });
      testMatch.same(await store.read(spaced), { value: '{"key":"k-1"}', version: '1' });
      // A mount of several segments, as `kv/team`.
      const nested = await mountOf('kv/team', 2);
      const api = await put('api', { key: 'k-2' }, nested);
      const team = new VaultSecretStore({ client: 'vault', mount: `/${nested}/`, name: 'team' });
      testMatch.same(await team.read(api), { value: '{"key":"k-2"}', version: '1' });
      // The server keeps numbers, booleans and objects as they were written, and an empty secret.
      const typed = await put('shop/typed', { port: 5432, isTls: true, pool: { max: 4 } });
      const read = await store.read(typed);
      testMatch.same(JSON.parse(read.value), { port: 5432, isTls: true, pool: { max: 4 } });
      const empty = await put('shop/empty', {});
      testMatch.same(await store.read(empty), { value: '{}', version: '1' });
    });

    test('[app-t271] a secret, a version and a mount that are not there, a deleted and a destroyed version are the 404 of the server; a version that is no number its 400; a KV version 1 mount is never read as version 2', async () => {
      attach();
      const store = new VaultSecretStore({ client: 'vault' });
      const db = await put('gone/db', { password: 'p-1' });
      await put('gone/db', { password: 'p-2' });
      const elsewhere = new VaultSecretStore({ client: 'vault', mount: `${RUN}-none` });
      for (const [what, work] of [
        ['secret', () => store.read(`${RUN}/gone/none`)],
        ['folder', () => store.read(`${RUN}/gone`)],
        ['version', () => store.read(`${db}?version=9`)],
        ['mount', () => elsewhere.read(db)],
      ] as const) {
        const error = await testTool.rejectionOf(work());
        assert.ok(error instanceof NotFoundError, what);
        assert.equal(hasToken(error), false, what);
      }
      assert.ok(
        (await testTool.rejectionOf(store.read(`${db}?version=two`))) instanceof BadRequestError,
      );
      // `vault kv delete` (a soft delete of the latest version): the secret is not read any more,
      // an older version still is when it is pinned; a destroyed version is gone for good.
      assert.equal((await vault('DELETE', `secret/data/${db}`)).status, 204);
      assert.ok((await testTool.rejectionOf(store.read(db))) instanceof NotFoundError);
      testMatch.same(await store.read(`${db}?version=1`), {
        value: '{"password":"p-1"}',
        version: '1',
      });
      assert.equal((await vault('PUT', `secret/destroy/${db}`, { versions: [1] })).status, 204);
      assert.ok(
        (await testTool.rejectionOf(store.read(`${db}?version=1`))) instanceof NotFoundError,
      );
      // A KV version 1 mount has no `data/` route: its secret is not found. One that is named
      // `data/...` and has a field `data` answers 200 without metadata, and is refused.
      const old = await mountOf('v1', 1);
      assert.equal((await vault('POST', `${old}/shop/db`, { password: 'p-1' })).status, 204);
      const first = new VaultSecretStore({ client: 'vault', mount: old, name: 'kv1' });
      assert.ok((await testTool.rejectionOf(first.read('shop/db'))) instanceof NotFoundError);
      const shaped = await vault('POST', `${old}/data/shop/db`, { data: { password: 'p-1' } });
      assert.equal(shaped.status, 204);
      const refused = await testTool.rejectionOf(first.read('shop/db'));
      assert.ok(refused instanceof SecretReadError);
      testMatch.like(refused.params, { store: 'kv1', secretName: 'shop/db' });
      assert.equal(JSON.stringify(refused.toJSON()).includes('p-1'), false);
    });

    test('[app-t272] a token reads what its policy lets it read and is refused elsewhere, as an unknown, a revoked and a missing token are (403, never the token in the error); a signer gives the renewed token to the same client', async () => {
      const allowed = await put('ok/db', { password: 'p-1' });
      const denied = await put('other/db', { password: 'p-2' });
      const limited = await tokenOf('ok');
      const store = new VaultSecretStore({ client: 'vault' });
      attach(limited);
      testMatch.same(await store.read(allowed), { value: '{"password":"p-1"}', version: '1' });
      // Outside the policy a secret that is there and one that is not answer alike.
      for (const secret of [denied, `${RUN}/other/none`]) {
        const error = await testTool.rejectionOf(store.read(secret));
        assert.ok(error instanceof HttpClientUpstreamError, secret);
        assert.equal(error.params['status'], 403, secret);
        assert.equal(hasToken(error), false, secret);
      }
      for (const token of ['not-a-token-of-this-server', '']) {
        attach(token);
        const error = await testTool.rejectionOf(store.read(allowed));
        assert.ok(error instanceof HttpClientUpstreamError, token);
        assert.equal(error.params['status'], 403, token);
      }
      // A token that ends (revoked here) and its follower: the signer is asked at every call.
      let current = await tokenOf('ok');
      detach();
      FetchProvider.create().client({ timeoutMs: 10_000 }).attach();
      new HttpClient({
        name: 'vault',
        baseUrl: liveUrl ?? '',
        timeoutMs: 10_000,
        signer: () => ({ 'X-Vault-Token': current }),
      }).attach();
      testMatch.like(await store.read(allowed), { version: '1' });
      assert.equal((await vault('POST', 'auth/token/revoke', { token: current })).status, 204);
      const ended = await testTool.rejectionOf(store.read(allowed));
      assert.ok(ended instanceof HttpClientUpstreamError);
      assert.equal(hasToken(ended), false);
      current = limited;
      testMatch.like(await store.read(allowed), { version: '1' });
    });

    test('[app-t273] a server that cannot be reached is a network error of the HTTP client; at the start it is a SecretReadError and no value is taken, as a missing secret and a refused token are', async () => {
      const db = await put('start/db', { password: 'p-1' });
      const down = `http://127.0.0.1:${String(await closedPort())}`;
      attach(liveToken, down);
      const store = new VaultSecretStore({ client: 'vault' });
      const unreachable = await testTool.rejectionOf(store.read(db));
      assert.ok(unreachable instanceof HttpClientNetworkError);
      assert.equal(hasToken(unreachable), false);
      for (const [cause, secret, token, baseUrl] of [
        [HttpClientNetworkError.name, db, liveToken, down],
        [NotFoundError.name, `${RUN}/start/none`, liveToken, liveUrl],
        [HttpClientUpstreamError.name, db, 'not-a-token-of-this-server', liveUrl],
      ] as const) {
        attach(token, baseUrl);
        use(`${secret}#password`);
        const error = await testTool.rejectionOf(configChanges.loadRemote());
        const text = JSON.stringify(error);
        assert.match(text, new RegExp(SecretReadError.name), cause);
        assert.match(text, new RegExp(cause), cause);
        assert.equal(hasToken(error), false, cause);
        assert.equal(config.get(DbConfig).password, 'none', cause);
        secretSources.$testReset();
        configChanges.$testReset();
        config.$testReset();
      }
    });

    test('[app-t274] on a real server a secret field is filled at the start and a new version is a rotation; an unchanged, a deleted and an unreachable secret keep the value', async () => {
      const db = await put('live/db', { username: 'shop', password: 'p-1' });
      attach();
      use(`${db}#password`);
      await configChanges.loadRemote();
      assert.equal(config.get(DbConfig).password, 'p-1');
      testMatch.same(await secretSources.refresh(), []);
      // `vault kv put` again: the version number goes up, the field takes the new value.
      const records = logger.$testCapture();
      await put('live/db', { username: 'shop', password: 'p-2' });
      testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
      assert.equal(config.get(DbConfig).password, 'p-2');
      testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
        actor: 'vault',
        reason: 'rotation',
      });
      assert.equal(JSON.stringify(records).includes('p-2'), false);
      // Deleted on the server, then the server away: the value stays, nothing is applied.
      assert.equal((await vault('DELETE', `secret/data/${db}`)).status, 204);
      testMatch.same(await secretSources.refresh(), []);
      assert.equal(config.get(DbConfig).password, 'p-2');
      attach(liveToken, `http://127.0.0.1:${String(await closedPort())}`);
      testMatch.same(await secretSources.refresh(), []);
      assert.equal(config.get(DbConfig).password, 'p-2');
      // The server is back with a new version: the client is looked up again, the field follows.
      attach();
      await put('live/db', { username: 'shop', password: 'p-3' });
      testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
      assert.equal(config.get(DbConfig).password, 'p-3');
    });

    test('[app-t287] a number and a boolean written through the API of a real server are taken as their text by #field; an object field stays a SecretFormatError', async () => {
      attach();
      const typed = await put('live/typed', { port: 5432, isTls: true, pool: { max: 4 } });
      for (const [field, text] of [
        ['port', '5432'],
        ['isTls', 'true'],
      ] as const) {
        use(`${typed}#${field}`, 'typed');
        await configChanges.loadRemote();
        assert.equal(config.get(DbConfig).password, text, field);
        secretSources.$testReset();
        configChanges.$testReset();
        config.$testReset();
      }
      // A new version with another number is a rotation to its text.
      use(`${typed}#port`, 'typed');
      await configChanges.loadRemote();
      await put('live/typed', { port: 6543 });
      testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
      assert.equal(config.get(DbConfig).password, '6543');
      secretSources.$testReset();
      configChanges.$testReset();
      config.$testReset();
      await put('live/typed', { pool: { max: 4 } });
      use(`${typed}#pool`, 'typed');
      const error = await testTool.rejectionOf(configChanges.loadRemote());
      assert.match(JSON.stringify(error), new RegExp(SecretFormatError.name));
      assert.equal(config.get(DbConfig).password, 'none');
    });
  },
);
