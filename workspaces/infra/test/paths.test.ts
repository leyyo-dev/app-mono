import { afterAll, describe, expect, it } from 'vitest';
import { config, Container, Lifecycle, provider, Registry, type ConfigSource } from '@leyyo/core';
import { httpServer, HttpServerHost, MemoryHttpProvider } from '@leyyo/server';
import { InfraHost } from '@leyyo/app-infra';

describe('[6.1] paths of the probes and the metrics', () => {
  afterAll(async () => {
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.$testReset();
  });

  it('[6.1.1] INFRA_HEALTH_PATH and INFRA_METRICS_PATH move the endpoints', async () => {
    const values: Record<string, unknown> = {
      INFRA_HEALTH_PATH: 'k8s',
      INFRA_METRICS_PATH: 'observability/metrics',
      INFRA_COLLECT_DEFAULT_METRICS: 'false',
    };
    const source: ConfigSource = {
      name: 'test',
      keys: () => Object.keys(values),
      get: (key) => values[key],
    };
    config.load({ sources: [source] });
    const memory = MemoryHttpProvider.create().attach();
    const lifecycle = new Lifecycle({
      container: new Container({ classes: [InfraHost, HttpServerHost] }),
      registry: new Registry(),
    });
    await lifecycle.start();
    try {
      expect((await memory.inject({ method: 'GET', path: '/k8s/live' })).body).toEqual({
        status: 'UP',
      });
      const scraped = await memory.inject({ method: 'GET', path: '/observability/metrics' });
      expect(scraped.status).toBe(200);
      expect(scraped.contentType).toContain('text/plain');
      expect((await memory.inject({ method: 'GET', path: '/infra/live' })).status).toBe(404);
    } finally {
      await lifecycle.stop();
    }
  });
});
