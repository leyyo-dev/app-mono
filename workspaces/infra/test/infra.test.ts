import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import {
  config,
  Container,
  Lifecycle,
  packageGuard,
  provider,
  Registry,
  type ConfigSource,
} from '@leyyo/core';
import { httpServer, HttpServerHost, MemoryHttpProvider } from '@leyyo/server';
import {
  health,
  InfraController,
  InfraHost,
  metrics,
  metricsAccess,
  SHUTDOWN_SIGNALS,
} from '@leyyo/app-infra';

const TOKEN = 'metrics-token';

describe('[4.1] infra endpoints', () => {
  let memory: MemoryHttpProvider;
  let lifecycle: Lifecycle;
  const get = (path: string, headers?: Record<string, string>) =>
    memory.inject({
      method: 'GET',
      path: `/orders-api/infra${path}`,
      ...(headers ? { headers } : {}),
    });

  beforeAll(() => {
    const values: Record<string, unknown> = {
      INFRA_CACHE_TTL_MS: '0',
      INFRA_METRICS_TOKEN: TOKEN,
      INFRA_COLLECT_DEFAULT_METRICS: 'false',
    };
    const source: ConfigSource = {
      name: 'test',
      keys: () => Object.keys(values),
      get: (key) => values[key],
    };
    config.load({ sources: [source] });
    memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    lifecycle = new Lifecycle({
      container: new Container({ classes: [InfraHost, HttpServerHost] }),
      registry: new Registry(),
    });
  });

  afterAll(async () => {
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.$testReset();
  });

  it('[4.1.1] probes before and after the start: startup and readiness follow the lifecycle', async () => {
    expect(new InfraController().startup(undefined)).toEqual({ status: 'DOWN' });
    const listeners = SHUTDOWN_SIGNALS.map((s) => process.listenerCount(s));
    await lifecycle.start();
    expect(SHUTDOWN_SIGNALS.map((s) => process.listenerCount(s))).toEqual(
      listeners.map((n) => n + 1),
    );
    expect((await get('/live')).body).toEqual({ status: 'UP' });
    const startup = await get('/startup');
    expect(startup.status).toBe(200);
    expect(startup.headers['Cache-Control']).toBe('no-store');
    health.register({ name: 'db', check: () => Promise.resolve() });
    const ready = await get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body).toMatchObject({ status: 'UP', components: { db: { status: 'UP' } } });
    const info = await get('/info');
    expect(info.headers['Cache-Control']).toBe('no-store');
    expect(info.body).toMatchObject({ stage: 'ready' });
    expect(typeof (info.body as { hostname: unknown }).hostname).toBe('string');
  });

  it('[4.1.2] metrics are text, behind the bearer token', async () => {
    metrics.createCounter({ name: 'infra_test_total', help: 'A test counter' }).inc();
    const denied = await get('/metrics');
    expect(denied.status).toBe(401);
    expect(denied.headers['WWW-Authenticate']).toBe('Bearer');
    expect(denied.body).toMatchObject({ name: 'leyyo.infra.MetricsUnauthorizedError' });
    expect((await get('/metrics', { Authorization: 'Bearer wrong' })).status).toBe(401);
    const allowed = await get('/metrics', { Authorization: `Bearer ${TOKEN}` });
    expect(allowed.status).toBe(200);
    expect(allowed.contentType).toContain('text/plain');
    expect(allowed.body).toContain('infra_test_total{');
    // The requests the server answered, by route template: the probes above.
    expect(allowed.body).toContain(
      'http_server_requests_total{method="GET",route="/orders-api/infra/live",status="200",',
    );
  });

  it('[4.1.3] draining fails the readiness; the signals are let go at shutdown', async () => {
    const listeners = SHUTDOWN_SIGNALS.map((s) => process.listenerCount(s));
    await lifecycle.stop();
    const ready = await get('/ready');
    expect(ready.status).toBe(503);
    expect(ready.body).toMatchObject({ status: 'DOWN', reason: 'draining' });
    expect(SHUTDOWN_SIGNALS.map((s) => process.listenerCount(s))).toEqual(
      listeners.map((n) => n - 1),
    );
  });

  it('[4.1.4] metricsAccess puts another check in the place of the token, with its own challenge', async () => {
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
      expect(denied.status).toBe(401);
      expect(denied.headers['WWW-Authenticate']).toBe('ApiKey');
      expect((await get('/metrics', { 'Api-Key': 'k1' })).status).toBe(200);
      expect(seen).toEqual([undefined, 'k1']);
    } finally {
      metricsAccess.$testReset();
    }
    // The token check again.
    expect((await get('/metrics', { Authorization: `Bearer ${TOKEN}` })).status).toBe(200);
  });
});

describe('[4.2] one copy per process', () => {
  it('[4.2.1] the key is set on globalThis under the shared symbol', () => {
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/app-infra/registry')]).toBe(
      true,
    );
    expect(packageGuard.has('@leyyo/app-infra')).toBe(true);
  });

  it('[4.2.2] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    const error = await import('@leyyo/app-infra').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.core.package.duplicate');
    expect((error as DeveloperError).params['packageName']).toBe('@leyyo/app-infra');
  });
});
