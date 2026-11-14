import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import {
  config,
  connections,
  DeveloperError,
  logger,
  ServiceUnavailableError,
  systemInfo,
  type ConfigSource,
} from '@leyyo/core';
import {
  HealthCheckTimeoutError,
  HealthService,
  serviceDependencies,
  serviceInfoReader,
} from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  const source: ConfigSource = {
    name: 'test',
    keys: () => Object.keys(values),
    get: (key) => values[key],
  };
  config.load({ sources: [source] });
}

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : `not-developer-error: ${String(e)}`;
  }
  return undefined;
};

afterEach(() => {
  config.$testReset();
});

describe('[1.1] health checks', () => {
  it('[1.1.1] all checks up is UP; a failing non-critical one is DEGRADED, a critical one DOWN', async () => {
    load({ INFRA_CACHE_TTL_MS: '0' });
    const health = new HealthService();
    let isCacheUp = true;
    let isDbUp = true;
    health.register({
      name: 'db',
      check: () => (isDbUp ? Promise.resolve() : Promise.reject(new Error('no db'))),
    });
    health.register({
      name: 'cache',
      critical: false,
      check: () =>
        Promise.resolve(isCacheUp ? undefined : { status: 'DOWN' as const, details: { nodes: 0 } }),
    });
    const up = await health.check();
    expect(up.status).toBe('UP');
    expect(up.components['db']).toMatchObject({ status: 'UP', critical: true });
    isCacheUp = false;
    const degraded = await health.check();
    expect(degraded.status).toBe('DEGRADED');
    expect(degraded.components['cache']).toMatchObject({ status: 'DOWN', details: { nodes: 0 } });
    isDbUp = false;
    const down = await health.check();
    expect(down.status).toBe('DOWN');
    expect(down.components['db']).toMatchObject({ status: 'DOWN' });
    expect(down.components['db']).not.toHaveProperty('error');
  });

  it('[1.1.2] a check that runs out of time is DOWN and its signal is aborted', async () => {
    load({ INFRA_CACHE_TTL_MS: '0' });
    const health = new HealthService();
    let reason: unknown;
    health.register({
      name: 'slow',
      timeoutMs: 10,
      check: (signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            reason = signal.reason;
            resolve();
          });
        }),
    });
    const report = await health.check();
    expect(report.status).toBe('DOWN');
    expect(report.components['slow']).not.toHaveProperty('error');
    expect(reason).toBeInstanceOf(HealthCheckTimeoutError);
  });

  it('[1.1.3] reports are cached; concurrent calls share one run', async () => {
    load({ INFRA_CACHE_TTL_MS: '60000' });
    const health = new HealthService();
    let runs = 0;
    health.register({
      name: 'db',
      check: () => {
        runs += 1;
        return Promise.resolve();
      },
    });
    await Promise.all([health.check(), health.check()]);
    await health.check();
    expect(runs).toBe(1);
  });

  it('[1.1.4] once shutting down every report is DOWN with the reason, without running checks', async () => {
    load();
    const health = new HealthService();
    let runs = 0;
    health.register({
      name: 'db',
      check: () => {
        runs += 1;
        return Promise.resolve();
      },
    });
    health.markShuttingDown('received SIGTERM');
    health.markShuttingDown('draining');
    const report = await health.check();
    expect(report).toMatchObject({ status: 'DOWN', reason: 'received SIGTERM', components: {} });
    expect(health.isShuttingDown).toBe(true);
    expect(runs).toBe(0);
  });

  it('[1.1.5] check names are kebab-case and registered once', () => {
    const health = new HealthService();
    const check = (): Promise<void> => Promise.resolve();
    expect(
      codeOf(() => {
        health.register({ name: 'Redis_Main', check });
      }),
    ).toBe('leyyo.infra.health.invalid-check-name');
    health.register({ name: 'redis', check });
    expect(
      codeOf(() => {
        health.register({ name: 'redis', check });
      }),
    ).toBe('leyyo.infra.health.duplicate-check');
  });

  it('[1.1.6] the service info is its own; the report has only the checks', async () => {
    load({
      DEPLOY_ENV: 'staging',
      REGION: 'eu-west-1',
      NODE_NAME: 'node-1',
      POD_NAMESPACE: 'orders',
      POD_IP: '10.0.0.7',
    });
    expect(serviceInfoReader.read()).toMatchObject({
      environment: 'staging',
      region: 'eu-west-1',
      node: 'node-1',
      namespace: 'orders',
      podIp: '10.0.0.7',
      coreVersion: systemInfo.coreVersion,
      stage: 'starting',
    });
    expect(typeof serviceInfoReader.read().uptimeSeconds).toBe('number');
    expect(Object.keys(await new HealthService().check()).sort()).toEqual([
      'components',
      'status',
      'timestamp',
    ]);
    config.$testReset();
    load();
    expect(serviceInfoReader.read().environment).toBeUndefined();
  });

  it('[1.1.7] $testReset forgets the checks, the cached report and the state', async () => {
    load();
    const service = new HealthService();
    service.register({ name: 'db', check: () => Promise.resolve() });
    service.markStarted();
    await service.check();
    service.markShuttingDown('test');
    service.$testReset();
    expect(service.isStarted).toBe(false);
    expect(service.isShuttingDown).toBe(false);
    expect((await service.check()).components).toEqual({});
    service.register({ name: 'db', check: () => Promise.resolve() });
  });

  it('[1.1.8] packages add parts to the service info; a failing part is left out', () => {
    serviceInfoReader.addPart('scheduler', () => ({ jobs: ['nightly-report'] }));
    serviceInfoReader.addPart('broken', () => {
      throw new DeveloperError('test.broken-part');
    });
    expect(serviceInfoReader.read().parts).toEqual({ scheduler: { jobs: ['nightly-report'] } });
    expect(
      codeOf(() => {
        serviceInfoReader.addPart('scheduler', () => ({}));
      }),
    ).toBe('leyyo.infra.info.duplicate-part');
    expect(
      codeOf(() => {
        serviceInfoReader.addPart('Bad Name', () => ({}));
      }),
    ).toBe('leyyo.infra.info.invalid-part-name');
    serviceInfoReader.$testReset();
    expect(serviceInfoReader.read().parts).toBeUndefined();
  });

  it('[1.1.9] the dependencies are declared by default, resolved or none on demand', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-info-'));
    onTestFinished(() => {
      serviceDependencies.$testReset();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const write = (file: string, json: unknown): void => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), JSON.stringify(json));
    };
    write('package.json', {
      name: '@acme/orders',
      dependencies: { '@leyyo/core': '^4.1.0', zod: '^4.0.0' },
      devDependencies: { vitest: '^5.0.0' },
    });
    write('package-lock.json', {
      packages: { 'node_modules/@leyyo/core': { version: '4.1.184' } },
    });
    write('node_modules/zod/package.json', { name: 'zod', version: '4.1.2' });
    serviceDependencies.$testReset(path.join(root, 'dist', 'main.js'));
    load();
    expect(serviceInfoReader.read().dependencies).toEqual({
      '@leyyo/core': '^4.1.0',
      zod: '^4.0.0',
    });
    config.$testReset();
    load({ INFRA_INFO_DEPENDENCIES: 'resolved' });
    expect(serviceInfoReader.read().dependencies).toEqual({
      '@leyyo/core': '4.1.184',
      zod: '4.1.2',
    });
    config.$testReset();
    load({ INFRA_INFO_DEPENDENCIES: 'none' });
    expect(serviceInfoReader.read()).not.toHaveProperty('dependencies');
  });

  it('[1.1.10] a connection check shows required and its users; required ones critical on demand', async () => {
    load({ INFRA_CACHE_TTL_MS: '0' });
    onTestFinished(() => {
      connections.$testReset();
    });
    const unavailable = (): Error => new ServiceUnavailableError();
    connections.markOptional('test-area', 'cache');
    const cache = await connections.open({
      area: 'test-area',
      name: 'cache',
      open: () => Promise.resolve(),
      unavailable,
    });
    const db = await connections.open({
      area: 'test-area',
      name: 'main',
      open: () => Promise.resolve(),
      unavailable,
    });
    db.use('OrderRepo');
    const service = new HealthService();
    service.register({
      name: 'cache',
      critical: false,
      connection: cache,
      check: () => Promise.resolve(),
    });
    service.register({
      name: 'db',
      critical: false,
      connection: db,
      check: () => Promise.reject(new Error('down')),
    });
    const report = await service.check();
    expect(report.status).toBe('DEGRADED');
    expect(report.components['cache']).toMatchObject({ required: false, critical: false });
    expect(report.components['cache']).not.toHaveProperty('usedBy');
    expect(report.components['db']).toMatchObject({ required: true, usedBy: ['OrderRepo'] });
    config.$testReset();
    load({ INFRA_CACHE_TTL_MS: '0', INFRA_CRITICAL_REQUIRED: 'true' });
    const strict = await service.check();
    expect(strict.status).toBe('DOWN');
    expect(strict.components['db']?.critical).toBe(true);
    expect(strict.components['cache']?.critical).toBe(false);
  });

  it('[1.1.11] the error of a failing check is logged, never put in the public report', async () => {
    load({ INFRA_CACHE_TTL_MS: '0' });
    const lines = logger.$testCapture();
    try {
      const service = new HealthService();
      service.register({
        name: 'db',
        check: () => Promise.reject(new Error('connect ECONNREFUSED db-admin@10.0.0.9:5432')),
      });
      const report = await service.check();
      expect(report.components['db']).toEqual({
        status: 'DOWN',
        critical: true,
        durationMs: report.components['db']?.durationMs,
      });
      expect(JSON.stringify(report)).not.toContain('ECONNREFUSED');
      const line = lines.find((l) => l.logger === 'leyyo.infra.HealthService');
      expect(line?.level).toBe('warn');
      expect(line?.fields).toMatchObject({ check: 'db' });
      expect(JSON.stringify(line)).toContain('ECONNREFUSED');
    } finally {
      logger.$testReset();
    }
  });
});
