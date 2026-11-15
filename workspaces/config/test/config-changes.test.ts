import { afterEach, describe, expect, it } from 'vitest';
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
import { testTool } from '@leyyo/core/testing';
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
  @Field('text') @ConfigKey() @Sealed() host = 'db.local';
  @Field('text') @Secret() @ConfigKey() password!: string;
  @Field('integer') @ConfigKey({ validate: (v) => Number(v) <= 100 }) poolSize = 10;
  @Field('integer') @ConfigKey() timeoutMs = 1_000;
  @Field('integer') port = 5432;
}

@Config('config.test.Cache', { prefix: 'CHG_CACHE', path: 'config.test.cache' })
class CacheConfig {
  @Field('integer') @ConfigKey() ttlMs = 60_000;
}

const load = (): void => {
  config.load({ sources: [testTool.source({ CHG_DB_PASSWORD: 's3cret' }, 'env')] });
};

afterEach(() => {
  config.$testReset();
  configChanges.$testReset();
});

describe('[1.1] applying a change', () => {
  it('[1.1.1] changes the fields someone listens to, field listeners first, and keeps an audit', async () => {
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
    expect(result).toMatchObject({ section: 'config.test.db', outcome: 'applied' });
    expect(config.get(DbConfig)).toMatchObject({ poolSize: 20, timeoutMs: 2_000 });
    expect(seen).toEqual(['field 10->20', 'section poolSize,timeoutMs']);
    expect(configChanges.audit.at(-1)).toMatchObject({
      actor: 'ops',
      reason: 'load',
      outcome: 'applied',
      changes: { poolSize: { previous: 10, next: 20 } },
    });
    expect(config.report().find((r) => r.key === 'config.test.db.poolSize')?.source).toBe('change');
    // The same values again change nothing and call nobody.
    const [again] = await configChanges.apply(
      { 'config.test.db': { poolSize: 20 } },
      { actor: 'ops' },
    );
    expect(again?.outcome).toBe('unchanged');
    expect(seen).toHaveLength(2);
  });

  it('[1.1.2] without a listener the values stay as loaded', async () => {
    load();
    const [result] = await configChanges.apply(
      { 'config.test.cache': { ttlMs: 5 } },
      { actor: 'ops' },
    );
    expect(result?.outcome).toBe('unchanged');
    expect(config.get(CacheConfig).ttlMs).toBe(60_000);
    // A field listener opens only its field.
    config.onChange(DbConfig, 'timeoutMs');
    await configChanges.apply(
      { 'config.test.db': { timeoutMs: 5, poolSize: 50 } },
      { actor: 'ops' },
    );
    expect(config.get(DbConfig)).toMatchObject({ timeoutMs: 5, poolSize: 10 });
  });

  it('[1.1.3] sealed and secret keys are dropped silently; a rotation changes secrets', async () => {
    load();
    config.onChange(DbConfig);
    const [dropped] = await configChanges.apply(
      { 'config.test.db': { host: 'other', password: 'new' } },
      { actor: 'x' },
    );
    expect(dropped?.outcome).toBe('unchanged');
    expect(config.get(DbConfig)).toMatchObject({ host: 'db.local', password: 's3cret' });
    const [rotated] = await configChanges.apply(
      { 'config.test.db': { host: 'other', password: 'rotated' } },
      { actor: 'vault', isRotation: true },
    );
    expect(rotated?.changes).toEqual({ password: { previous: '***', next: '***' } });
    expect(config.get(DbConfig)).toMatchObject({ host: 'db.local', password: 'rotated' });
    expect(configChanges.audit.at(-1)?.changes).toEqual({
      password: { previous: '***', next: '***' },
    });
  });

  it('[1.1.4] unknown sections and keys, and values that do not fit, refuse the whole change of the section', async () => {
    load();
    config.onChange(DbConfig);
    const results = await configChanges.apply(
      {
        'config.test.nothing': { a: 1 },
        'config.test.db': { poolSize: 50, port: 1 },
      },
      { actor: 'x' },
    );
    expect(results.map((r) => r.outcome)).toEqual(['refused', 'refused']);
    expect(results[1]?.error?.message).toContain('unknown key port');
    for (const values of [{ poolSize: 'many' }, { poolSize: 500 }, { poolSize: 13 }]) {
      const [result] = await configChanges.apply({ 'config.test.db': values }, { actor: 'x' });
      expect(result?.error).toBeInstanceOf(ConfigChangeRefusedError);
      expect(result?.error?.group).toBe('validation');
      expect(result?.error?.params).toMatchObject({ $status: 422, section: 'config.test.db' });
    }
    expect(config.get(DbConfig).poolSize).toBe(10);
    expect(configChanges.audit).toHaveLength(0);
  });

  it('[1.1.5] a failing listener rolls the section back and tells those that ran', async () => {
    load();
    const calls: number[] = [];
    @Injectable()
    class Pool {
      @OnConfigChange(DbConfig, 'poolSize') resize(next: number): void {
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
    expect(result?.outcome).toBe('rolled-back');
    expect(result?.error).toBeInstanceOf(ConfigChangeRolledBackError);
    expect(config.get(DbConfig).poolSize).toBe(10);
    expect(calls).toEqual([99, 10]);
    expect(configChanges.audit.at(-1)?.outcome).toBe('rolled-back');
  });

  it('[1.1.6] async listeners are awaited, one change of a section at a time', async () => {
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
    expect(order).toEqual(['start 20', 'end 20', 'start 30', 'end 30']);
    expect(config.get(DbConfig).poolSize).toBe(30);
  });

  it('[1.1.7] @InjectConfig always reads the current values', async () => {
    load();
    config.onChange(DbConfig, 'poolSize');
    class Uses {
      @InjectConfig(DbConfig) accessor db!: DbConfig;
    }
    const uses = new Uses();
    expect(uses.db.poolSize).toBe(10);
    await configChanges.apply({ 'config.test.db': { poolSize: 30 } }, { actor: 'x' });
    expect(uses.db.poolSize).toBe(30);
  });

  it('[1.1.8] the audit keeps only the newest CHANGE_AUDIT_LIMIT changes', async () => {
    load();
    config.onChange(DbConfig, 'poolSize');
    const total = CHANGE_AUDIT_LIMIT + 5;
    for (let index = 1; index <= total; index++) {
      await configChanges.apply(
        { 'config.test.db': { poolSize: 10 + (index % 2) } },
        { actor: `a${String(index)}` },
      );
    }
    expect(configChanges.audit).toHaveLength(CHANGE_AUDIT_LIMIT);
    expect(configChanges.audit[0]?.actor).toBe('a6');
    expect(configChanges.audit.at(-1)?.actor).toBe(`a${String(total)}`);
  });

  it('[1.1.9] a listener that never settles is given up: the section is rolled back and the queue goes on', async () => {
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
    expect(performance.now() - started).toBeLessThan(1000);
    expect(stuck?.outcome).toBe('rolled-back');
    expect(stuck?.error).toBeInstanceOf(ConfigChangeRolledBackError);
    expect(stuck?.error?.$causes[0]).toBeInstanceOf(ConfigChangeTimeoutError);
    expect(next?.outcome).toBe('applied');
    expect(config.get(DbConfig).poolSize).toBe(30);
    // The field listener took 77, took it back, then took 30.
    expect(calls).toEqual([77, 10, 30]);
  });
});

describe('[1.2] schema, remote sources and the lifecycle', () => {
  it('[1.2.1] the schema marks sealed, secret and open fields', () => {
    load();
    config.onChange(DbConfig, 'poolSize');
    const db = configChanges.schema().find((s) => s.name === 'config.test.db');
    expect(db?.fields).toEqual([
      { field: 'host', key: 'host', isSealed: true, isSecret: false, isOpen: false },
      { field: 'password', key: 'password', isSealed: false, isSecret: true, isOpen: false },
      { field: 'poolSize', key: 'poolSize', isSealed: false, isSecret: false, isOpen: true },
      { field: 'timeoutMs', key: 'timeoutMs', isSealed: false, isSecret: false, isOpen: false },
    ]);
  });

  it('[1.2.2] remote values are start values: every field takes them; a failing source fails the load', async () => {
    load();
    configChanges.useRemote({
      name: 'vault',
      load: () =>
        Promise.resolve({ CHG_DB_PASSWORD: 'from-vault', 'config.test.db': { host: 'remote' } }),
    });
    await configChanges.loadRemote();
    expect(config.get(DbConfig)).toMatchObject({ password: 'from-vault', host: 'remote' });
    expect(config.report().find((r) => r.key === 'CHG_DB_PASSWORD')?.source).toBe('vault');
    configChanges.useRemote({ name: 'broken', load: () => Promise.reject(new Error('down')) });
    await expect(configChanges.loadRemote()).rejects.toThrow(ConfigLoadError);
    expect(config.get(DbConfig).password).toBe('from-vault');
  });

  it('[1.2.3] the lifecycle loads remote sources at bootstrap and checks listeners at start', async () => {
    load();
    configChanges.useRemote({
      name: 'server',
      load: () => Promise.resolve({ 'config.test.cache': { ttlMs: 7 } }),
    });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(config.get(CacheConfig).ttlMs).toBe(7);
    await lifecycle.stop();

    @Injectable()
    class Wrong {
      @OnConfigChange(DbConfig, 'host') never(): void {
        // never called
      }
    }
    const failing = testTool.lifecycle([Wrong]);
    await expect(failing.start()).rejects.toMatchObject({
      code: 'leyyo.core.config.listen-locked-field',
    });
  });
});
