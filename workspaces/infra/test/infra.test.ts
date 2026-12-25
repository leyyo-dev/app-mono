import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import type { DeveloperError, Lifecycle } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { config, packageGuard, provider, ServiceUnavailableError } from '@leyyo/core';
import { httpServer, HttpServerHost, MemoryHttpProvider } from '@leyyo/server';
import {
  health,
  InfraController,
  InfraMetricsController,
  InfraHost,
  metrics,
  metricsAccess,
  SHUTDOWN_SIGNALS,
} from '@leyyo/app-infra';

const TOKEN = 'metrics-token';

describe('infra endpoints', () => {
  let memory: MemoryHttpProvider;
  let lifecycle: Lifecycle;
  const get = (path: string, headers?: Record<string, string>) =>
    memory.inject({
      method: 'GET',
      path: `/orders-api/infra${path}`,
      ...(headers ? { headers } : {}),
    });

  // A new object per load: a source forgets its secrets once they are read.
  const values = (): Record<string, unknown> => ({
    INFRA_CACHE_TTL_MS: '0',
    INFRA_METRICS_TOKEN: TOKEN,
    INFRA_COLLECT_DEFAULT_METRICS: 'false',
  });
  const bearer = { Authorization: `Bearer ${TOKEN}` };

  beforeAll(() => {
    config.load({ sources: [testTool.source(values())] });
    memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    lifecycle = testTool.lifecycle([
      InfraHost,
      HttpServerHost,
      InfraController,
      InfraMetricsController,
    ]);
  });

  afterAll(async () => {
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.$testReset();
  });

  test('[app-t115] probes before and after the start: startup and readiness follow the lifecycle', async () => {
    testMatch.same(new InfraController().startup(undefined), { status: 'DOWN' });
    const listeners = SHUTDOWN_SIGNALS.map((s) => process.listenerCount(s));
    await lifecycle.start();
    testMatch.same(
      SHUTDOWN_SIGNALS.map((s) => process.listenerCount(s)),
      listeners.map((n) => n + 1),
    );
    testMatch.same((await get('/live')).body, { status: 'UP' });
    const startup = await get('/startup');
    assert.equal(startup.status, 200);
    assert.equal(startup.headers['Cache-Control'], 'no-store');
    health.register({ name: 'db', check: () => Promise.resolve() });
    const ready = await get('/ready', bearer);
    assert.equal(ready.status, 200);
    testMatch.like(ready.body, { status: 'UP', components: { db: { status: 'UP' } } });
    const info = await get('/info');
    assert.equal(info.headers['Cache-Control'], 'no-store');
    testMatch.like(info.body, { stage: 'ready' });
    assert.equal(typeof (info.body as { hostname: unknown }).hostname, 'string');
  });

  test('[app-t116] metrics are text, behind the bearer token', async () => {
    metrics.createCounter({ name: 'infra_test_total', help: 'A test counter' }).inc();
    const denied = await get('/metrics');
    assert.equal(denied.status, 401);
    assert.equal(denied.headers['WWW-Authenticate'], 'Bearer');
    testMatch.like(denied.body, { name: 'leyyo.infra.MetricsUnauthorizedError' });
    assert.equal((await get('/metrics', { Authorization: 'Bearer wrong' })).status, 401);
    const allowed = await get('/metrics', { Authorization: `Bearer ${TOKEN}` });
    assert.equal(allowed.status, 200);
    assert.ok(allowed.contentType?.includes('text/plain'));
    assert.ok(String(allowed.body).includes('infra_test_total{'));
    // The requests the server answered, by route template: the probes above.
    assert.ok(
      String(allowed.body).includes(
        'http_server_requests_total{method="GET",route="/orders-api/infra/live",status="200",',
      ),
    );
  });

  test('[app-t148] /ready shows its components only with the metrics token, or to all on demand', async () => {
    // The check of t115 is still registered.
    const anonymous = await get('/ready');
    assert.equal(anonymous.status, 200);
    testMatch.same(anonymous.body, { status: 'UP' });
    testMatch.same((await get('/ready', { Authorization: 'Bearer wrong' })).body, { status: 'UP' });
    testMatch.like((await get('/ready', bearer)).body, { components: { db: { status: 'UP' } } });
    config.$testReset();
    config.load({
      sources: [testTool.source({ ...values(), INFRA_PUBLIC_READY_DETAILS: 'true' })],
    });
    try {
      testMatch.like((await get('/ready')).body, {
        status: 'UP',
        components: { db: { status: 'UP' } },
      });
    } finally {
      config.$testReset();
      config.load({ sources: [testTool.source(values())] });
    }
  });

  test('[app-t117] draining fails the readiness; the signals are let go at shutdown', async () => {
    const listeners = SHUTDOWN_SIGNALS.map((s) => process.listenerCount(s));
    await lifecycle.stop();
    const ready = await get('/ready', bearer);
    assert.equal(ready.status, 503);
    testMatch.like(ready.body, { status: 'DOWN', reason: 'draining' });
    // Without the token: the status only, never the reason.
    const anonymous = await get('/ready');
    assert.equal(anonymous.status, 503);
    testMatch.same(anonymous.body, { status: 'DOWN' });
    testMatch.same(
      SHUTDOWN_SIGNALS.map((s) => process.listenerCount(s)),
      listeners.map((n) => n - 1),
    );
  });

  test('[app-t118] metricsAccess puts another check in the place of the token, with its own challenge', async () => {
    const seen: (string | undefined)[] = [];
    metricsAccess.use(({ headers }) => {
      seen.push(headers['api-key']);
      return Promise.resolve(
        headers['api-key'] === 'k1'
          ? { isAllowed: true }
          : { isAllowed: false, challenge: 'ApiKey' },
      );
    });
    try {
      const denied = await get('/metrics', { Authorization: `Bearer ${TOKEN}` });
      assert.equal(denied.status, 401);
      assert.equal(denied.headers['WWW-Authenticate'], 'ApiKey');
      assert.equal((await get('/metrics', { 'Api-Key': 'k1' })).status, 200);
      testMatch.same(seen, [undefined, 'k1']);
    } finally {
      metricsAccess.$testReset();
    }
    // The token check again.
    assert.equal((await get('/metrics', { Authorization: `Bearer ${TOKEN}` })).status, 200);
  });

  test('[app-t292] a metrics access check that fails or hangs never decides the readiness', async () => {
    const healthy = await get('/ready', { Authorization: `Bearer ${TOKEN}` });
    try {
      for (const check of [
        () => Promise.reject(new ServiceUnavailableError()),
        () => new Promise<never>(() => undefined),
      ]) {
        metricsAccess.use(check);
        const ready = await get('/ready');
        assert.equal(ready.status, healthy.status);
        testMatch.same(ready.body, { status: (healthy.body as { status: string }).status });
      }
    } finally {
      metricsAccess.$testReset();
    }
  });
});

describe('one copy per process', () => {
  test('[app-t119] the key is set on globalThis under the shared symbol', () => {
    assert.equal(
      (globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/app-infra/registry')],
      true,
    );
    assert.equal(packageGuard.has('@leyyo/app-infra'), true);
  });

  test('[app-t120] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    const error = await testTool.rejectionOf(import('@leyyo/app-infra'));
    assert.equal((error as DeveloperError).code, 'leyyo.core.package.duplicate');
    assert.equal((error as DeveloperError).params['packageName'], '@leyyo/app-infra');
  });
});
