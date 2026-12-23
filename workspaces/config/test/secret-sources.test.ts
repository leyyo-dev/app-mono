import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, ConfigKey, Field, logger, Secret } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  configChanges,
  DEFAULT_SECRET_READ_TIMEOUT_MS,
  SecretFormatError,
  SecretReadError,
  SecretReadLimit,
  secretSources,
  SecretTimeoutError,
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
      store: new SecretStoreMemory().set('prod/db', '{"password":[7],"hidden":"top-secret"}'),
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

describe('the fields of a JSON secret', () => {
  test('[app-t282] a #field that is a number or a boolean is taken as its text, at the start and at a rotation; null, an object, an array, a missing field and a number beyond the doubles stay a SecretFormatError', async () => {
    load();
    const store = new SecretStoreMemory().set(
      'prod/db',
      '{"port":5432,"isTls":true,"ratio":1.50,"big":9007199254740993,"off":false,"zero":0}',
    );
    secretSources.use({
      store,
      secrets: { [SECTION]: { password: 'prod/db#port', apiKey: 'prod/db#isTls' } },
    });
    await configChanges.loadRemote();
    assert.equal(config.get(DbConfig).password, '5432');
    assert.equal(config.get(DbConfig).apiKey, 'true');
    // A rotation to another number is applied as its text.
    store.set('prod/db', { port: 6543, isTls: false });
    testMatch.like(await secretSources.refresh(), [{ outcome: 'applied' }]);
    assert.equal(config.get(DbConfig).password, '6543');
    assert.equal(config.get(DbConfig).apiKey, 'false');

    // The text is what JavaScript writes for the number JSON.parse read: no zeros kept, and a
    // whole number beyond 2^53 is the nearest double.
    for (const [field, text] of [
      ['ratio', '1.5'],
      ['big', '9007199254740992'],
      ['off', 'false'],
      ['zero', '0'],
    ] as const) {
      secretSources.$testReset();
      configChanges.$testReset();
      config.$testReset();
      load();
      secretSources.use({
        store: new SecretStoreMemory().set(
          'prod/db',
          '{"ratio":1.50,"big":9007199254740993,"off":false,"zero":0}',
        ),
        secrets: { [SECTION]: { password: `prod/db#${field}` } },
      });
      await configChanges.loadRemote();
      assert.equal(config.get(DbConfig).password, text, field);
    }

    for (const field of ['none', 'pool', 'hosts', 'missing', 'huge']) {
      secretSources.$testReset();
      configChanges.$testReset();
      config.$testReset();
      load();
      secretSources.use({
        store: new SecretStoreMemory().set(
          'prod/db',
          '{"none":null,"pool":{"max":4},"hosts":["top-secret"],"huge":1e400}',
        ),
        secrets: { [SECTION]: { password: `prod/db#${field}` } },
      });
      const wrong = await testTool.rejectionOf(configChanges.loadRemote());
      const text = textOf(wrong);
      assert.match(text, new RegExp(SecretFormatError.name), field);
      assert.match(text, /has no text, number or boolean field/, field);
      assert.doesNotMatch(text, /top-secret/, field);
      assert.equal(config.get(DbConfig).password, 'from-env', field);
    }
  });
});

describe('the time limit of a read', () => {
  test('[app-t286] SecretReadLimit ends a read at timeoutMs with SecretTimeoutError and aborts its signal, also when the read ignores it; a read that settles sooner keeps its answer or its error; 0 sets no limit; a wrong timeoutMs is a developer error', async () => {
    assert.equal(DEFAULT_SECRET_READ_TIMEOUT_MS, 10_000);
    assert.equal(new SecretReadLimit('cloud', undefined).timeoutMs, 10_000);
    for (const timeoutMs of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648]) {
      assert.throws(
        () => new SecretReadLimit('cloud', timeoutMs),
        testMatch.error({ code: 'leyyo.config.secrets.invalid-timeout' }),
        String(timeoutMs),
      );
    }
    const limit = new SecretReadLimit('cloud', 50);
    // A read that never settles and never looks at the signal.
    let given: AbortSignal | undefined;
    const startedAt = Date.now();
    const late = await testTool.rejectionOf(
      limit.run('prod/db', (signal) => {
        given = signal;
        return new Promise<string>(() => undefined);
      }),
    );
    assert.ok(late instanceof SecretTimeoutError);
    testMatch.like(late.params, { store: 'cloud', secret: 'prod/db', timeoutMs: 50 });
    assert.equal(given?.aborted, true);
    assert.ok(Date.now() - startedAt < 2000);
    // A read that follows the signal: the error of the limit is the answer, not its own.
    const followed = await testTool.rejectionOf(
      limit.run(
        'prod/db',
        (signal) =>
          new Promise<string>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new SecretReadError({ store: 'sdk', secret: 'aborted' }));
            });
          }),
      ),
    );
    assert.ok(followed instanceof SecretTimeoutError);
    // Sooner than the limit: the answer or the error of the read, and the signal stays open.
    let open: AbortSignal | undefined;
    assert.equal(
      await limit.run('prod/db', (signal) => {
        open = signal;
        return Promise.resolve('p-1');
      }),
      'p-1',
    );
    assert.equal(open?.aborted, false);
    const own = new SecretReadError({ store: 'sdk', secret: 'prod/db' });
    assert.equal(await testTool.rejectionOf(limit.run('prod/db', () => Promise.reject(own))), own);
    // No limit: no signal, and the read is left to its client.
    const free = new SecretReadLimit('cloud', 0);
    assert.equal(
      await free.run('prod/db', (signal) => Promise.resolve(signal === undefined)),
      true,
    );

    // Through the sources the timeout is the cause of the SecretReadError of the start.
    load();
    const slow: SecretStore = {
      name: 'slow',
      read: (secret) => limit.run(secret, () => new Promise(() => undefined)),
    };
    secretSources.use({ store: slow, secrets: { [SECTION]: { password: 'prod/db' } } });
    const failed = textOf(await testTool.rejectionOf(configChanges.loadRemote()));
    assert.match(failed, new RegExp(SecretReadError.name));
    assert.match(failed, new RegExp(SecretTimeoutError.name));
    assert.equal(config.get(DbConfig).password, 'from-env');
  });
});
