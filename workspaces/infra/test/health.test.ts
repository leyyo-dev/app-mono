import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  backgroundWork,
  config,
  connections,
  DeveloperError,
  logger,
  ServiceUnavailableError,
  systemInfo,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { httpServer } from '@leyyo/server';
import {
  health,
  HealthCheckTimeoutError,
  InfraConfig,
  InfraController,
  InfraHost,
  serviceDependencies,
  serviceInfoReader,
} from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  config.load({ sources: [testTool.source(values)] });
}

afterEach(() => {
  health.$testReset();
  config.$testReset();
});

describe('health checks', () => {
  test('[app-t197] both probes wait for the startup completion predicate', async () => {
    load();
    let didStart = false;
    const host = new InfraHost();
    const probes = new InfraController();
    const context = {
      signal: new AbortController().signal,
      timeoutMs: 1000,
      isStartupComplete: () => didStart,
    };
    host.start({ ...context, stage: 'ready' });
    onTestFinished(() => {
      host.stop();
    });
    host.serve({ ...context, stage: 'serve' });

    assert.equal(probes.startup(undefined).status, 'DOWN');
    const before = await health.check();
    assert.equal(before.status, 'DOWN');
    assert.equal(before.reason, 'starting');

    didStart = true;
    assert.equal(probes.startup(undefined).status, 'UP');
    assert.equal((await health.check()).status, 'UP');
  });

  test('[app-t104] all checks up is UP; a failing non-critical one is DEGRADED, a critical one DOWN', async () => {
    load({ INFRA_CACHE_TTL_MS: '0' });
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
    assert.equal(up.status, 'UP');
    testMatch.like(up.components['db'], { status: 'UP', critical: true });
    isCacheUp = false;
    const degraded = await health.check();
    assert.equal(degraded.status, 'DEGRADED');
    testMatch.like(degraded.components['cache'], { status: 'DOWN', details: { nodes: 0 } });
    isDbUp = false;
    const down = await health.check();
    assert.equal(down.status, 'DOWN');
    testMatch.like(down.components['db'], { status: 'DOWN' });
    assert.ok(!('error' in (down.components['db'] ?? {})));
  });

  test('[app-t205] a failing check is warned once per outage, and said again when it passes', async () => {
    load({ INFRA_CACHE_TTL_MS: '0' });
    const lines = logger.$testCapture();
    let isDbUp = false;
    health.register({
      name: 'db',
      check: () => (isDbUp ? Promise.resolve() : Promise.reject(new Error('no db'))),
    });
    for (let probe = 0; probe < 3; probe++) {
      await health.check();
    }
    isDbUp = true;
    await health.check();
    isDbUp = false;
    await health.check();
    testMatch.same(
      lines.filter((l) => l.level !== 'debug').map((l) => l.message),
      ['a health check failed', 'a health check passes again', 'a health check failed'],
    );
  });

  test('[app-t295] a dependency that hangs does not hold the probes: the last report answers, its check runs once', async () => {
    load({ INFRA_CACHE_TTL_MS: '0', INFRA_CHECK_TIMEOUT_MS: '1500' });
    let isHanging = false;
    let runs = 0;
    health.register({
      name: 'search',
      critical: false,
      check: () => {
        runs += 1;
        return isHanging ? new Promise<void>(() => undefined) : Promise.resolve();
      },
    });
    assert.equal((await health.check()).status, 'UP');
    isHanging = true;
    const startedAt = performance.now();
    assert.equal((await health.check()).status, 'UP');
    assert.ok(performance.now() - startedAt < 1000);
    // The run under way fills the report of the next probe.
    await vi.waitFor(async () => {
      assert.equal((await health.check()).status, 'DEGRADED');
    }, 4000);
    assert.equal((await health.check()).status, 'DEGRADED');
    assert.equal(runs, 2);
    // A shutdown is told at once, whatever hangs.
    health.markShuttingDown('stopping');
    assert.equal((await health.check()).status, 'DOWN');
  });

  test('[app-t105] a check that runs out of time is DOWN and its signal is aborted', async () => {
    load({ INFRA_CACHE_TTL_MS: '0' });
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
    assert.equal(report.status, 'DOWN');
    assert.ok(!('error' in (report.components['slow'] ?? {})));
    assert.ok(reason instanceof HealthCheckTimeoutError);
  });

  test('[app-t106] reports are cached; concurrent calls share one run', async () => {
    load({ INFRA_CACHE_TTL_MS: '60000' });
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
    assert.equal(runs, 1);
  });

  test('[app-t107] once shutting down every report is DOWN with the reason, without running checks', async () => {
    load();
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
    testMatch.like(report, { status: 'DOWN', reason: 'received SIGTERM', components: {} });
    assert.equal(health.isShuttingDown, true);
    assert.equal(runs, 0);
  });

  test('[app-t108] check names are kebab-case and registered once', () => {
    const check = (): Promise<void> => Promise.resolve();
    assert.equal(
      testTool.codeOf(() => {
        health.register({ name: 'Redis_Main', check });
      }),
      'leyyo.infra.health.invalid-check-name',
    );
    health.register({ name: 'redis', check });
    assert.equal(
      testTool.codeOf(() => {
        health.register({ name: 'redis', check });
      }),
      'leyyo.infra.health.duplicate-check',
    );
  });

  test('[app-t109] the service info is its own; the report has only the checks', async () => {
    load({
      DEPLOY_ENV: 'staging',
      REGION: 'eu-west-1',
      NODE_NAME: 'node-1',
      POD_NAMESPACE: 'orders',
      POD_IP: '10.0.0.7',
    });
    testMatch.like(serviceInfoReader.read(), {
      environment: 'staging',
      region: 'eu-west-1',
      node: 'node-1',
      namespace: 'orders',
      podIp: '10.0.0.7',
      coreVersion: systemInfo.coreVersion,
      stage: 'starting',
    });
    assert.equal(typeof serviceInfoReader.read().uptimeSeconds, 'number');
    testMatch.same(Object.keys(await health.check()).sort(), ['components', 'status', 'timestamp']);
    config.$testReset();
    load();
    assert.equal(serviceInfoReader.read().environment, undefined);
  });

  test('[app-t172] the service info counts the deferred work that has not settled yet', async () => {
    load();
    await backgroundWork.settle();
    assert.equal(serviceInfoReader.read().backgroundWorkPending, 0);
    let finish!: () => void;
    backgroundWork.defer(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    assert.equal(serviceInfoReader.read().backgroundWorkPending, 1);
    finish();
    await backgroundWork.settle();
    assert.equal(serviceInfoReader.read().backgroundWorkPending, 0);
  });

  test('[app-t206] the startup probe waits for the warm-up of the routes (SERVER_SHOULD_WARM_UP)', () => {
    load();
    health.markStarted();
    const warm = vi.spyOn(httpServer, 'isWarm', 'get').mockReturnValue(false);
    onTestFinished(() => {
      warm.mockRestore();
      health.$testReset();
    });
    assert.equal(health.isStarted, false);
    warm.mockReturnValue(true);
    assert.equal(health.isStarted, true);
  });

  test('[app-t110] $testReset forgets the checks, the cached report and the state', async () => {
    load();
    const service = health;
    service.register({ name: 'db', check: () => Promise.resolve() });
    service.markStarted();
    await service.check();
    service.markShuttingDown('test');
    service.$testReset();
    assert.equal(service.isStarted, false);
    assert.equal(service.isShuttingDown, false);
    testMatch.same((await service.check()).components, {});
    service.register({ name: 'db', check: () => Promise.resolve() });
  });

  test('[app-t111] packages add parts to the service info; a failing part is left out', () => {
    serviceInfoReader.addPart('scheduler', () => ({ jobs: ['nightly-report'] }));
    serviceInfoReader.addPart('broken', () => {
      throw new DeveloperError('test.broken-part');
    });
    testMatch.same(serviceInfoReader.read().parts, { scheduler: { jobs: ['nightly-report'] } });
    assert.equal(
      testTool.codeOf(() => {
        serviceInfoReader.addPart('scheduler', () => ({}));
      }),
      'leyyo.infra.info.duplicate-part',
    );
    assert.equal(
      testTool.codeOf(() => {
        serviceInfoReader.addPart('Bad Name', () => ({}));
      }),
      'leyyo.infra.info.invalid-part-name',
    );
    serviceInfoReader.$testReset();
    assert.equal(serviceInfoReader.read().parts, undefined);
  });

  test('[app-t112] the dependencies are declared or resolved on demand', () => {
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
    load({ INFRA_INFO_DEPENDENCIES: 'declared' });
    testMatch.same(serviceInfoReader.read().dependencies, {
      '@leyyo/core': '^4.1.0',
      zod: '^4.0.0',
    });
    config.$testReset();
    load({ INFRA_INFO_DEPENDENCIES: 'resolved' });
    testMatch.same(serviceInfoReader.read().dependencies, {
      '@leyyo/core': '4.1.184',
      zod: '4.1.2',
    });
    config.$testReset();
    load({ INFRA_INFO_DEPENDENCIES: 'none' });
    assert.ok(!('dependencies' in serviceInfoReader.read()));
  });

  test('[app-t147] /infra/info lists no dependency versions by default', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-info-'));
    onTestFinished(() => {
      serviceDependencies.$testReset();
      fs.rmSync(root, { recursive: true, force: true });
    });
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: '@acme/orders', dependencies: { zod: '^4.0.0' } }),
    );
    serviceDependencies.$testReset(path.join(root, 'dist', 'main.js'));
    load();
    assert.equal(config.get(InfraConfig).infoDependencies, 'none');
    assert.ok(!('dependencies' in serviceInfoReader.read()));
  });

  test('[app-t113] a connection check shows required and its users; required ones critical on demand', async () => {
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
    const service = health;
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
    assert.equal(report.status, 'DEGRADED');
    testMatch.like(report.components['cache'], { required: false, critical: false });
    assert.ok(!('usedBy' in (report.components['cache'] ?? {})));
    testMatch.like(report.components['db'], { required: true, usedBy: ['OrderRepo'] });
    config.$testReset();
    load({ INFRA_CACHE_TTL_MS: '0', INFRA_CRITICAL_REQUIRED: 'true' });
    const strict = await service.check();
    assert.equal(strict.status, 'DOWN');
    assert.equal(strict.components['db']?.critical, true);
    assert.equal(strict.components['cache']?.critical, false);
  });

  test('[app-t114] the error of a failing check is logged, never put in the public report', async () => {
    load({ INFRA_CACHE_TTL_MS: '0' });
    const lines = logger.$testCapture();
    try {
      const service = health;
      service.register({
        name: 'db',
        check: () => Promise.reject(new Error('connect ECONNREFUSED db-admin@10.0.0.9:5432')),
      });
      const report = await service.check();
      testMatch.same(report.components['db'], {
        status: 'DOWN',
        critical: true,
        durationMs: report.components['db']?.durationMs,
      });
      assert.ok(!JSON.stringify(report).includes('ECONNREFUSED'));
      const line = lines.find((l) => l.logger === 'leyyo.infra.HealthService');
      assert.equal(line?.level, 'warn');
      testMatch.like(line.fields, { check: 'db' });
      assert.ok(JSON.stringify(line).includes('ECONNREFUSED'));
    } finally {
      logger.$testReset();
    }
  });
});
