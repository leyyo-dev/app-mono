import { afterEach, describe, expect, it } from 'vitest';
import { config, DeveloperError, systemInfo, type ConfigSource } from '@leyyo/core';
import { HealthCheckTimeoutError, HealthService, serviceInfoReader } from '@leyyo/app-infra';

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
    expect(down.components['db']).toMatchObject({ status: 'DOWN', error: 'no db' });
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
    expect(report.components['slow']?.error).toContain('did not finish within 10 ms');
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
});
