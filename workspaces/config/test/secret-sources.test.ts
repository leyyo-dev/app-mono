import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, ConfigKey, Field, logger, Secret } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  configChanges,
  SecretFormatError,
  SecretReadError,
  secretSources,
  type SecretStore,
} from '@leyyo/app-config';
import { SecretStoreMemory } from '@leyyo/app-config/testing';

@Config('config.test.SecretDb', { prefix: 'SEC_DB', path: 'config.test.secret-db' })
class DbConfig {
  @Field('leyyo.core.PlainText')
  @ConfigKey()
  user = 'app';
  @Field('leyyo.core.PlainText')
  @Secret()
  @ConfigKey()
  password!: string;
  @Field('leyyo.core.PlainText')
  @Secret()
  @ConfigKey()
  apiKey = 'none';
}

const SECTION = 'config.test.secret-db';

const load = (env: Record<string, unknown> = {}): void => {
  config.load({ sources: [testTool.source({ SEC_DB_PASSWORD: 'from-env', ...env }, 'env')] });
};

afterEach(() => {
  vi.useRealTimers();
  secretSources.$testReset();
  configChanges.$testReset();
  config.$testReset();
  logger.$testReset();
});

/** Every text of what may be shown or logged, to look for a secret in. */
const textOf = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v instanceof Error
      ? { name: v.name, message: v.message, stack: v.stack, cause: v.cause, own: Object.entries(v) }
      : v,
  );

describe('the start', () => {
  test('[app-t234] the secrets fill the secret fields above the environment, each secret read once', async () => {
    load();
    const store = new SecretStoreMemory()
      .set('prod/db', { password: 'p-1', apiKey: 'k-1' })
      .set('prod/token', 'plain');
    secretSources.use({
      store,
      secrets: { [SECTION]: { password: 'prod/db#password', apiKey: 'prod/db#apiKey' } },
    });
    await configChanges.loadRemote();
    testMatch.like(config.get(DbConfig), { user: 'app', password: 'p-1', apiKey: 'k-1' });
    testMatch.same(store.asked, ['prod/db']);
    testMatch.like(
      config.report().find((r) => r.key.endsWith('password')),
      { source: 'memory' },
    );
  });

  test('[app-t235] a store fills only secret fields; any other target stops the start', async () => {
    load();
    secretSources.use({
      store: new SecretStoreMemory().set('prod/user', 'root'),
      secrets: { [SECTION]: { user: 'prod/user' } },
    });
    const error = await testTool.rejectionOf(configChanges.loadRemote());
    assert.match(textOf(error), /leyyo\.config\.secrets\.not-secret/);
    assert.equal(config.get(DbConfig).user, 'app');
  });

  test('[app-t236] a store that fails, or a JSON secret without the field, stops the start without the value', async () => {
    load();
    const down = new SecretStoreMemory('down');
    down.isDown = true;
    secretSources.use({ store: down, secrets: { [SECTION]: { password: 'prod/db' } } });
    const failed = await testTool.rejectionOf(configChanges.loadRemote());
    assert.match(textOf(failed), new RegExp(SecretReadError.name));
    assert.equal(config.get(DbConfig).password, 'from-env');

    secretSources.$testReset();
    configChanges.$testReset();
    secretSources.use({
      store: new SecretStoreMemory().set('prod/db', '{"password":7,"hidden":"top-secret"}'),
      secrets: { [SECTION]: { password: 'prod/db#password' } },
    });
    const wrong = await testTool.rejectionOf(configChanges.loadRemote());
    const text = textOf(wrong);
    assert.match(text, new RegExp(SecretFormatError.name));
    assert.doesNotMatch(text, /top-secret/);
    assert.equal(config.get(DbConfig).password, 'from-env');

    secretSources.$testReset();
    configChanges.$testReset();
    secretSources.use({
      store: new SecretStoreMemory().set('prod/db', 'not json top-secret'),
      secrets: { [SECTION]: { password: 'prod/db#password' } },
    });
    assert.doesNotMatch(
      textOf(await testTool.rejectionOf(configChanges.loadRemote())),
      /top-secret/,
    );
  });

  test('[app-t237] a source needs a named store and secrets, each store and field once', () => {
    const store = new SecretStoreMemory();
    for (const secrets of [
      {},
      { [SECTION]: { password: '' } },
      { [SECTION]: { password: 'a#' } },
    ]) {
      assert.equal(
        testTool.codeOf(() => {
          secretSources.use({ store, secrets });
        }),
        'leyyo.config.secrets.invalid-options',
      );
    }
    assert.equal(
      testTool.codeOf(() => {
        secretSources.use({
          store: new SecretStoreMemory(' '),
          secrets: { [SECTION]: { a: 'b' } },
        });
      }),
      'leyyo.config.secrets.invalid-options',
    );
    secretSources.use({ store, secrets: { [SECTION]: { password: 'prod/db' } } });
    assert.equal(
      testTool.codeOf(() => {
        secretSources.use({ store, secrets: { [SECTION]: { apiKey: 'prod/key' } } });
      }),
      'leyyo.config.secrets.duplicate',
    );
    assert.equal(
      testTool.codeOf(() => {
        secretSources.use({
          store: new SecretStoreMemory('other'),
          secrets: { [SECTION]: { password: 'prod/db' } },
        });
      }),
      'leyyo.config.secrets.duplicate',
    );
  });
});

describe('rotation', () => {
  test('[app-t238] a rotated secret reaches its field; logs, audit and schema never show it', async () => {
    load();
    const records = logger.$testCapture();
    const store = new SecretStoreMemory().set('prod/db', { password: 'old-pass-1' });
    secretSources.use({ store, secrets: { [SECTION]: { password: 'prod/db#password' } } });
    await configChanges.loadRemote();
    testMatch.same(await secretSources.refresh(), []);
    store.set('prod/db', { password: 'new-pass-2' });
    const results = await secretSources.refresh();
    testMatch.like(results, [
      { section: SECTION, outcome: 'applied', changes: { password: { next: '***' } } },
    ]);
    assert.equal(config.get(DbConfig).password, 'new-pass-2');
    testMatch.like(configChanges.audit.at(-1), {
      actor: 'memory',
      reason: 'rotation',
      changes: { password: { previous: '***', next: '***' } },
    });
    const shown = textOf([records, configChanges.audit, configChanges.schema()]);
    assert.doesNotMatch(shown, /old-pass-1|new-pass-2/);
    assert.ok(records.some((r) => r.message === 'secrets rotated'));
    testMatch.same(await secretSources.refresh(), []);
  });

  test('[app-t239] a secret that cannot be read again keeps its value and is tried next time', async () => {
    load();
    const records = logger.$testCapture();
    const store = new SecretStoreMemory().set('prod/db', { password: 'p-1' });
    secretSources.use({ store, secrets: { [SECTION]: { password: 'prod/db#password' } } });
    await configChanges.loadRemote();
    store.isDown = true;
    store.set('prod/db', { password: 'p-2' });
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(config.get(DbConfig).password, 'p-1');
    store.isDown = false;
    store.set('prod/db', '{"other":"p-3"}');
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(
      records.filter((r) => r.message === 'secret refresh failed').length,
      2,
      textOf(records),
    );
    store.set('prod/db', { password: 'p-4' });
    await secretSources.refresh();
    assert.equal(config.get(DbConfig).password, 'p-4');
  });

  test('[app-t240] a store without versions is compared by a digest of the value', async () => {
    load();
    let value = 'v-1';
    const store: SecretStore = {
      name: 'plain',
      read: () => Promise.resolve({ value }),
    };
    secretSources.use({ store, secrets: { [SECTION]: { apiKey: 'key' } } });
    await configChanges.loadRemote();
    assert.equal(config.get(DbConfig).apiKey, 'v-1');
    testMatch.same(await secretSources.refresh(), []);
    value = 'v-2';
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).apiKey, 'v-2');
  });

  test('[app-t241] the lifecycle reads the stores at the start and again every CONFIG_SECRETS_REFRESH_MS', async () => {
    vi.useFakeTimers();
    load({ CONFIG_SECRETS_REFRESH_MS: '60000' });
    const store = new SecretStoreMemory().set('prod/db', { password: 'p-1' });
    secretSources.use({ store, secrets: { [SECTION]: { password: 'prod/db#password' } } });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    assert.equal(config.get(DbConfig).password, 'p-1');
    store.set('prod/db', { password: 'p-2' });
    await vi.advanceTimersByTimeAsync(60_000);
    assert.equal(config.get(DbConfig).password, 'p-2');
    await lifecycle.stop();
    store.set('prod/db', { password: 'p-3' });
    await vi.advanceTimersByTimeAsync(120_000);
    assert.equal(config.get(DbConfig).password, 'p-2');
  });

  test('[app-t242] CONFIG_SECRETS_REFRESH_MS=0 reads the stores only at the start', async () => {
    vi.useFakeTimers();
    load({ CONFIG_SECRETS_REFRESH_MS: '0' });
    const store = new SecretStoreMemory().set('prod/db', { password: 'p-1' });
    secretSources.use({ store, secrets: { [SECTION]: { password: 'prod/db#password' } } });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    store.set('prod/db', { password: 'p-2' });
    await vi.advanceTimersByTimeAsync(600_000);
    assert.equal(config.get(DbConfig).password, 'p-1');
    testMatch.same(store.asked, ['prod/db']);
    await lifecycle.stop();
  });
});
