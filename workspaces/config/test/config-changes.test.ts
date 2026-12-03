import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  Config,
  config,
  ConfigKey,
  ConfigLoadError,
  Container,
  Field,
  Injectable,
  InjectConfig,
  OnConfigChange,
  Sealed,
  Secret,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  CHANGE_AUDIT_LIMIT,
  ConfigChangeRefusedError,
  ConfigChangeRolledBackError,
  ConfigChangeTimeoutError,
  configChanges,
} from '@leyyo/app-config';

@Config('config.test.Db', {
  prefix: 'CHG_DB',
  path: 'config.test.db',
  validate: (v) => Number(v['poolSize']) !== 13,
})
class DbConfig {
  @Field('leyyo.core.PlainText')
  @ConfigKey()
  @Sealed()
  host = 'db.local';
  @Field('leyyo.core.PlainText')
  @Secret()
  @ConfigKey()
  password!: string;
  @Field('leyyo.core.Integer')
  @ConfigKey({ validate: (v) => Number(v) <= 100 })
  poolSize = 10;
  @Field('leyyo.core.Integer')
  @ConfigKey()
  timeoutMs = 1_000;
  @Field('leyyo.core.Integer')
  port = 5432;
}

@Config('config.test.Cache', { prefix: 'CHG_CACHE', path: 'config.test.cache' })
class CacheConfig {
  @Field('leyyo.core.Integer')
  @ConfigKey()
  ttlMs = 60_000;
}

const load = (): void => {
  config.load({ sources: [testTool.source({ CHG_DB_PASSWORD: 's3cret' }, 'env')] });
};

afterEach(() => {
  config.$testReset();
  configChanges.$testReset();
});

describe('applying a change', () => {
  test('[app-t51] changes the fields someone listens to, field listeners first, and keeps an audit', async () => {
    load();
    const seen: string[] = [];
    config.onChange(DbConfig, (changes) => {
      seen.push(`section ${Object.keys(changes).join(',')}`);
    });
    config.onChange(DbConfig, 'poolSize', (next, previous) => {
      seen.push(`field ${String(previous)}->${String(next)}`);
    });
    const [result] = await configChanges.apply(
      { 'config.test.db': { poolSize: '20', timeoutMs: 2_000 } },
      { actor: 'ops', reason: 'load' },
    );
    testMatch.like(result, { section: 'config.test.db', outcome: 'applied' });
    testMatch.like(config.get(DbConfig), { poolSize: 20, timeoutMs: 2_000 });
    testMatch.same(seen, ['field 10->20', 'section poolSize,timeoutMs']);
    testMatch.like(configChanges.audit.at(-1), {
      actor: 'ops',
      reason: 'load',
      outcome: 'applied',
      changes: { poolSize: { previous: 10, next: 20 } },
    });
    assert.equal(
      config.report().find((r) => r.key === 'config.test.db.poolSize')?.source,
      'change',
    );
    // The same values again change nothing and call nobody.
    const [again] = await configChanges.apply(
      { 'config.test.db': { poolSize: 20 } },
      { actor: 'ops' },
    );
    assert.equal(again?.outcome, 'unchanged');
    assert.equal(seen.length, 2);
  });

  test('[app-t52] without a listener the values stay as loaded', async () => {
    load();
    const [result] = await configChanges.apply(
      { 'config.test.cache': { ttlMs: 5 } },
      { actor: 'ops' },
    );
    assert.equal(result?.outcome, 'unchanged');
    assert.equal(config.get(CacheConfig).ttlMs, 60_000);
    // A field listener opens only its field.
    config.onChange(DbConfig, 'timeoutMs');
    await configChanges.apply(
      { 'config.test.db': { timeoutMs: 5, poolSize: 50 } },
      { actor: 'ops' },
    );
    testMatch.like(config.get(DbConfig), { timeoutMs: 5, poolSize: 10 });
  });

  test('[app-t53] sealed and secret keys are dropped silently; a rotation changes secrets', async () => {
    load();
    config.onChange(DbConfig);
    const [dropped] = await configChanges.apply(
      { 'config.test.db': { host: 'other', password: 'new' } },
      { actor: 'x' },
    );
    assert.equal(dropped?.outcome, 'unchanged');
    testMatch.like(config.get(DbConfig), { host: 'db.local', password: 's3cret' });
    const [rotated] = await configChanges.apply(
      { 'config.test.db': { host: 'other', password: 'rotated' } },
      { actor: 'vault', isRotation: true },
    );
    testMatch.same(rotated?.changes, { password: { previous: '***', next: '***' } });
    testMatch.like(config.get(DbConfig), { host: 'db.local', password: 'rotated' });
    testMatch.same(configChanges.audit.at(-1)?.changes, {
      password: { previous: '***', next: '***' },
    });
  });

  test('[app-t54] unknown sections and keys, and values that do not fit, refuse the whole change of the section', async () => {
    load();
    config.onChange(DbConfig);
    const results = await configChanges.apply(
      {
        'config.test.nothing': { a: 1 },
        'config.test.db': { poolSize: 50, port: 1 },
      },
      { actor: 'x' },
    );
    testMatch.same(
      results.map((r) => r.outcome),
      ['refused', 'refused'],
    );
    assert.ok(results[1]?.error?.message.includes('unknown key port'));
    for (const values of [{ poolSize: 'many' }, { poolSize: 500 }, { poolSize: 13 }]) {
      const [result] = await configChanges.apply({ 'config.test.db': values }, { actor: 'x' });
      assert.ok(result?.error instanceof ConfigChangeRefusedError);
      assert.equal(result.error.group, 'validation');
      testMatch.like(result.error.params, { $status: 422, section: 'config.test.db' });
    }
    assert.equal(config.get(DbConfig).poolSize, 10);
    assert.equal(configChanges.audit.length, 0);
  });

  test('[app-t55] a failing listener rolls the section back and tells those that ran', async () => {
    load();
    const calls: number[] = [];
    @Injectable()
    class Pool {
      @OnConfigChange(DbConfig, 'poolSize')
      resize(next: number): void {
        calls.push(next);
      }
    }
    config.onChange(DbConfig, () => {
      if (config.get(DbConfig).poolSize === 99) {
        throw new Error('cannot resize');
      }
    });
    const container = new Container({ classes: [Pool] });
    const [result] = await configChanges.apply(
      { 'config.test.db': { poolSize: 99 } },
      { actor: 'x', container },
    );
    assert.equal(result?.outcome, 'rolled-back');
    assert.ok(result.error instanceof ConfigChangeRolledBackError);
    assert.equal(config.get(DbConfig).poolSize, 10);
    testMatch.same(calls, [99, 10]);
    assert.equal(configChanges.audit.at(-1)?.outcome, 'rolled-back');
  });

  test('[app-t56] async listeners are awaited, one change of a section at a time', async () => {
    load();
    const order: string[] = [];
    config.onChange(DbConfig, 'poolSize', async (next) => {
      order.push(`start ${String(next)}`);
      await testTool.settle(10);
      order.push(`end ${String(next)}`);
    });
    await Promise.all([
      configChanges.apply({ 'config.test.db': { poolSize: 20 } }, { actor: 'a' }),
      configChanges.apply({ 'config.test.db': { poolSize: 30 } }, { actor: 'b' }),
    ]);
    testMatch.same(order, ['start 20', 'end 20', 'start 30', 'end 30']);
    assert.equal(config.get(DbConfig).poolSize, 30);
  });

  test('[app-t57] @InjectConfig always reads the current values', async () => {
    load();
    config.onChange(DbConfig, 'poolSize');
    class Uses {
      @InjectConfig(DbConfig)
      accessor db!: DbConfig;
    }
    const uses = new Uses();
    assert.equal(uses.db.poolSize, 10);
    await configChanges.apply({ 'config.test.db': { poolSize: 30 } }, { actor: 'x' });
    assert.equal(uses.db.poolSize, 30);
  });

  test('[app-t58] the audit keeps only the newest CHANGE_AUDIT_LIMIT changes', async () => {
    load();
    config.onChange(DbConfig, 'poolSize');
    const total = CHANGE_AUDIT_LIMIT + 5;
    for (let index = 1; index <= total; index++) {
      await configChanges.apply(
        { 'config.test.db': { poolSize: 10 + (index % 2) } },
        { actor: `a${String(index)}` },
      );
    }
    assert.equal(configChanges.audit.length, CHANGE_AUDIT_LIMIT);
    assert.equal(configChanges.audit[0]?.actor, 'a6');
    assert.equal(configChanges.audit.at(-1)?.actor, `a${String(total)}`);
  });

  test('[app-t59] a listener that never settles is given up: the section is rolled back and the queue goes on', async () => {
    config.load({
      sources: [
        testTool.source(
          { CHG_DB_PASSWORD: 's3cret', CONFIG_CHANGES_HANDLER_TIMEOUT_MS: '50' },
          'env',
        ),
      ],
    });
    const calls: number[] = [];
    config.onChange(DbConfig, 'poolSize', (next) => {
      calls.push(next as number);
    });
    config.onChange(DbConfig, () =>
      config.get(DbConfig).poolSize === 77 ? new Promise<void>(() => undefined) : undefined,
    );
    const started = performance.now();
    const [[stuck], [next]] = await Promise.all([
      configChanges.apply({ 'config.test.db': { poolSize: 77 } }, { actor: 'a' }),
      configChanges.apply({ 'config.test.db': { poolSize: 30 } }, { actor: 'b' }),
    ]);
    assert.ok(performance.now() - started < 1000);
    assert.equal(stuck?.outcome, 'rolled-back');
    assert.ok(stuck.error instanceof ConfigChangeRolledBackError);
    assert.ok(stuck.error.$causes[0] instanceof ConfigChangeTimeoutError);
    assert.equal(next?.outcome, 'applied');
    assert.equal(config.get(DbConfig).poolSize, 30);
    // The field listener took 77, took it back, then took 30.
    testMatch.same(calls, [77, 10, 30]);
  });

  test('[app-t60] a sealed key and a bad value refuse the change; a good value reaches the listener (site card config-while-running)', async () => {
    const resized: (readonly [number, number])[] = [];
    // leyyo-sample-start: app#1
    @Config('velo.orders.Db', { prefix: 'DB', path: 'orders.db' })
    class DbConfig {
      @Field('leyyo.core.PlainText')
      @ConfigKey()
      @Sealed()
      host = 'db.local';
      @Field('leyyo.core.Integer')
      @ConfigKey({ validate: (v) => Number(v) <= 100 })
      poolSize = 10;
    }

    @Injectable()
    class Pool {
      @OnConfigChange(DbConfig, 'poolSize')
      resize(next: number, previous: number) {
        resized.push([previous, next]);
      }
    }
    // leyyo-sample-end
    load();
    const lifecycle = testTool.lifecycle([Pool]);
    await lifecycle.start();
    const [refused] = await configChanges.apply(
      { 'orders.db': { poolSize: 500, host: 'evil.local' } },
      { actor: 'ops' },
    );
    assert.equal(refused?.outcome, 'refused');
    assert.ok(refused.error instanceof ConfigChangeRefusedError);
    testMatch.like(refused.error.params, { $status: 422, section: 'orders.db' });
    testMatch.like(config.get(DbConfig), { host: 'db.local', poolSize: 10 });
    testMatch.same(resized, []);
    // A good value is taken; the sealed host is still dropped.
    const [applied] = await configChanges.apply(
      { 'orders.db': { poolSize: 20, host: 'evil.local' } },
      { actor: 'ops' },
    );
    assert.equal(applied?.outcome, 'applied');
    testMatch.like(config.get(DbConfig), { host: 'db.local', poolSize: 20 });
    testMatch.same(resized, [[10, 20]]);
    await lifecycle.stop();
  });
});

describe('schema, remote sources and the lifecycle', () => {
  test('[app-t61] the schema marks sealed, secret and open fields', () => {
    load();
    config.onChange(DbConfig, 'poolSize');
    const db = configChanges.schema().find((s) => s.name === 'config.test.db');
    testMatch.same(db?.fields, [
      { field: 'host', key: 'host', isSealed: true, isSecret: false, isOpen: false },
      { field: 'password', key: 'password', isSealed: false, isSecret: true, isOpen: false },
      { field: 'poolSize', key: 'poolSize', isSealed: false, isSecret: false, isOpen: true },
      { field: 'timeoutMs', key: 'timeoutMs', isSealed: false, isSecret: false, isOpen: false },
    ]);
  });

  test('[app-t62] remote values are start values: every field takes them; a failing source fails the load', async () => {
    load();
    configChanges.useRemote({
      name: 'vault',
      load: () =>
        Promise.resolve({ CHG_DB_PASSWORD: 'from-vault', 'config.test.db': { host: 'remote' } }),
    });
    await configChanges.loadRemote();
    testMatch.like(config.get(DbConfig), { password: 'from-vault', host: 'remote' });
    assert.equal(config.report().find((r) => r.key === 'CHG_DB_PASSWORD')?.source, 'vault');
    configChanges.useRemote({ name: 'broken', load: () => Promise.reject(new Error('down')) });
    await assert.rejects(configChanges.loadRemote(), ConfigLoadError);
    assert.equal(config.get(DbConfig).password, 'from-vault');
  });

  test('[app-t63] the lifecycle loads remote sources at bootstrap and checks listeners at start', async () => {
    load();
    configChanges.useRemote({
      name: 'server',
      load: () => Promise.resolve({ 'config.test.cache': { ttlMs: 7 } }),
    });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    assert.equal(config.get(CacheConfig).ttlMs, 7);
    await lifecycle.stop();

    @Injectable()
    class Wrong {
      @OnConfigChange(DbConfig, 'host')
      never(): void {
        // never called
      }
    }
    const failing = testTool.lifecycle([Wrong]);
    await assert.rejects(
      failing.start(),
      testMatch.error({
        code: 'leyyo.core.config.listen-locked-field',
      }),
    );
  });
});
