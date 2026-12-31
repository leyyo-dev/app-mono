import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  Alias,
  BaseError,
  Config,
  config,
  ConfigKey,
  ConfigLoadError,
  Field,
  lifecycleExtensions,
  logger,
  Sealed,
  Secret,
  sourceSettings,
} from '@leyyo/core';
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
  test('[app-t238] a rotated secret reaches its field; logs and schema never show it', async () => {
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
    testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
      actor: 'memory',
      reason: 'rotation',
      changes: { password: '[Redacted]' },
    });
    const shown = textOf([records, configChanges.schema()]);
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
    testMatch.like(late.params, { store: 'cloud', secretName: 'prod/db', timeoutMs: 50 });
    assert.equal(given?.aborted, true);
    assert.ok(Date.now() - startedAt < 2000);
    // A read that follows the signal: the error of the limit is the answer, not its own.
    const followed = await testTool.rejectionOf(
      limit.run(
        'prod/db',
        (signal) =>
          new Promise<string>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new SecretReadError({ store: 'sdk', secretName: 'aborted' }));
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
    const own = new SecretReadError({ store: 'sdk', secretName: 'prod/db' });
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

/** The config of a driver, as leyyo's own have it: on demand, no path, sealed, a user with an alias. */
@Config('config.test.Driver', { prefix: 'SEC_SQL', onDemand: true })
class DriverConfig {
  @Field('leyyo.core.PlainText')
  @Sealed()
  host!: string;
  @Field('leyyo.core.PlainText')
  @Alias('SECUSER')
  @Sealed()
  user!: string;
  @Field('leyyo.core.PlainText')
  @Secret()
  @Sealed()
  password!: string;
}

/** A section of a package without a path whose secret may change while running (the hub's keys). */
@Config('config.test.Signer', { prefix: 'SEC_SIGN' })
class SignerConfig {
  @Field('leyyo.core.PlainText')
  owner = 'nobody';
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  key: string | undefined;
}

describe('fields by their environment key', () => {
  const configure = (name = 'main') =>
    sourceSettings.of<DriverConfig, DriverConfig>(
      DriverConfig,
      DriverConfig,
      { area: 'sql', name },
      'main',
    );
  const source = (env: Record<string, unknown>): void => {
    config.useSources(testTool.source({ SEC_DB_PASSWORD: 'x', ...env }, 'env'));
  };

  test('[app-t324] the store fills the user and the password of a driver and of a named connection before the first hook; nothing of them is in the environment', async () => {
    const main = configure();
    const reports = configure('reports');
    source({ SEC_SQL_HOST: 'db', SEC_SQL_REPORTS_HOST: 'db-2' });
    secretSources.use({
      store: new SecretStoreMemory()
        .set('database', { user: 'app-a', password: 'p-a' })
        .set('reports', { user: 'app-r', password: 'p-r' }),
      secrets: {
        SEC_SQL_USER: 'database#user',
        SEC_SQL_PASSWORD: 'database#password',
        SEC_SQL_REPORTS_USER: 'reports#user',
        SEC_SQL_REPORTS_PASSWORD: 'reports#password',
        SEC_SIGN_KEY: 'database#password',
      },
    });
    let seen: unknown;
    lifecycleExtensions.add({
      name: 'config.test.Reader',
      bootstrap: () => {
        seen = sourceSettings.read(main, { area: 'sql', name: 'main' });
        return Promise.resolve();
      },
      attach: () => () => undefined,
    });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    lifecycleExtensions.add({ name: 'config.test.Reader', attach: () => () => undefined });
    testMatch.like(seen, { config: { host: 'db', user: 'app-a', password: 'p-a' } });
    testMatch.like(sourceSettings.read(reports, { area: 'sql', name: 'reports' }), {
      config: { host: 'db-2', user: 'app-r', password: 'p-r' },
    });
    assert.equal(config.get(SignerConfig).key, 'p-a');
    await lifecycle.stop();
  });

  test('[app-t325] a store that gives nothing fails the start with the key; a missing key nobody fills fails the first load', async () => {
    configure();
    source({ SEC_SQL_HOST: 'db' });
    secretSources.use({
      store: new SecretStoreMemory().set('database', { user: '', password: 'p' }),
      secrets: { SEC_SQL_USER: 'database#user', SEC_SQL_PASSWORD: 'database#password' },
    });
    const empty = await testTool.rejectionOf(testTool.lifecycle().start());
    assert.ok(empty instanceof ConfigLoadError);
    testMatch.same(
      empty.items.map((i) => BaseError.cast(i).params['key']),
      ['SEC_SQL_USER'],
    );

    secretSources.$testReset();
    configChanges.$testReset();
    config.$testReset();
    configure();
    source({});
    const store = new SecretStoreMemory().set('database', { user: 'u', password: 'p' });
    secretSources.use({
      store,
      secrets: { SEC_SQL_USER: 'database#user', SEC_SQL_PASSWORD: 'database#password' },
    });
    const host = await testTool.rejectionOf(testTool.lifecycle().start());
    assert.ok(host instanceof ConfigLoadError);
    testMatch.same(
      host.items.map((i) => BaseError.cast(i).params['key']),
      ['SEC_SQL_HOST'],
    );
    testMatch.same(store.asked, []);
  });

  test('[app-t326] two stores may fill one section; the first does not fail for the keys of the second', async () => {
    configure();
    source({ SEC_SQL_HOST: 'db', SEC_SQL_USER: 'from-env' });
    config.load();
    secretSources.use({
      store: new SecretStoreMemory('one').set('sign', 'k-1'),
      secrets: { SEC_SIGN_KEY: 'sign' },
    });
    secretSources.use({
      store: new SecretStoreMemory('two').set('pass', 'p-2'),
      secrets: { SEC_SQL_PASSWORD: 'pass' },
    });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    testMatch.like(config.get(DriverConfig), { user: 'from-env', password: 'p-2' });
    assert.equal(config.get(SignerConfig).key, 'k-1');
    await lifecycle.stop();
  });

  test('[app-t327] a field that is no secret is filled only beside a secret one from the same secret; an unknown key, an alias and a field given twice stop the start', async () => {
    const cases: readonly [Record<string, string | Record<string, string>>, RegExp][] = [
      [{ SEC_SQL_USER: 'database#user' }, /leyyo\.config\.secrets\.not-secret/],
      [
        { SEC_SQL_USER: 'other#user', SEC_SQL_PASSWORD: 'database#password' },
        /leyyo\.config\.secrets\.not-secret/,
      ],
      [
        { SEC_SIGN_OWNER: 'database#user', SEC_SQL_PASSWORD: 'database#password' },
        /leyyo\.config\.secrets\.not-secret/,
      ],
      [{ SEC_SQL_PASWORD: 'database#password' }, /leyyo\.config\.secrets\.unknown-key/],
      [
        { SECUSER: 'database#user', SEC_SQL_PASSWORD: 'database#password' },
        /leyyo\.config\.secrets\.unknown-key/,
      ],
      [
        { SEC_DB_PASSWORD: 'database#password', [SECTION]: { password: 'database#password' } },
        /leyyo\.config\.secrets\.duplicate/,
      ],
    ];
    for (const [secrets, expected] of cases) {
      secretSources.$testReset();
      configChanges.$testReset();
      config.$testReset();
      load();
      secretSources.use({
        store: new SecretStoreMemory()
          .set('database', { user: 'u', password: 'p' })
          .set('other', { user: 'o' }),
        secrets,
      });
      assert.match(textOf(await testTool.rejectionOf(configChanges.loadRemote())), expected);
    }
  });

  test('[app-t328] a rotation changes an open section as a whole and leaves a sealed one, user and password together, to the next start', async () => {
    configure();
    source({ SEC_SQL_HOST: 'db' });
    const records = logger.$testCapture();
    const store = new SecretStoreMemory()
      .set('database', { user: 'app-a', password: 'pass-a' })
      .set('sign', { owner: 'one', key: 'key-1' });
    secretSources.use({
      store,
      secrets: {
        SEC_SQL_USER: 'database#user',
        SEC_SQL_PASSWORD: 'database#password',
        SEC_SIGN_OWNER: 'sign#owner',
        SEC_SIGN_KEY: 'sign#key',
      },
    });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    store
      .set('database', { user: 'app-b', password: 'pass-b' })
      .set('sign', { owner: 'two', key: 'key-2' });
    testMatch.like(await secretSources.refresh(), [
      {
        section: 'config.test.Signer',
        outcome: 'applied',
        changes: { owner: { previous: 'one', next: 'two' }, key: { next: '***' } },
      },
    ]);
    testMatch.like(config.get(SignerConfig), { owner: 'two', key: 'key-2' });
    testMatch.like(config.get(DriverConfig), { user: 'app-a', password: 'pass-a' });
    const sealed = records.filter((r) => r.message.startsWith('a rotated secret is taken'));
    testMatch.like(sealed, [{ fields: { keys: ['SEC_SQL_USER', 'SEC_SQL_PASSWORD'] } }]);
    // Said once for a rotation, not at every refresh.
    testMatch.same(await secretSources.refresh(), []);
    assert.equal(records.filter((r) => r.message.startsWith('a rotated secret')).length, 1);
    assert.doesNotMatch(textOf(records), /pass-[ab]|key-[12]/);
    await lifecycle.stop();
  });

  test('[app-t329] the log names the secret that cannot be read', async () => {
    load();
    const records = logger.$testCapture();
    const store = new SecretStoreMemory('secret-hub').set('prod/db', { password: 'p-1' });
    secretSources.use({ store, secrets: { [SECTION]: { password: 'prod/db#password' } } });
    await configChanges.loadRemote();
    store.isDown = true;
    await secretSources.refresh();
    const line = records.find((r) => r.message === 'secret refresh failed');
    testMatch.like(line?.fields, { store: 'secret-hub', secretName: 'prod/db' });
    assert.match(textOf(line), /Secret prod\/db of secret-hub cannot be read/);
  });
});
