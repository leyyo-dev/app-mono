import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { httpServer, HttpServerHost, MemoryHttpProvider } from '@leyyo/server';
import { InfraController, InfraHost, InfraMetricsController } from '@leyyo/app-infra';

describe('paths of the probes and the metrics', () => {
  afterAll(async () => {
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.$testReset();
  });

  test('[app-t127] INFRA_HEALTH_PATH and INFRA_METRICS_PATH move the endpoints', async () => {
    const values: Record<string, unknown> = {
      INFRA_HEALTH_PATH: 'k8s',
      INFRA_METRICS_PATH: 'observability/metrics',
      INFRA_COLLECT_DEFAULT_METRICS: 'false',
      // Metrics without a token are open only in a stated development (deployment of core).
      DEPLOY_ENV: 'development',
    };
    config.load({ sources: [testTool.source(values)] });
    const memory = MemoryHttpProvider.create().attach();
    const lifecycle = testTool.lifecycle([
      InfraHost,
      HttpServerHost,
      InfraController,
      InfraMetricsController,
    ]);
    await lifecycle.start();
    try {
      testMatch.same((await memory.inject({ method: 'GET', path: '/k8s/live' })).body, {
        status: 'UP',
      });
      const scraped = await memory.inject({ method: 'GET', path: '/observability/metrics' });
      assert.equal(scraped.status, 200);
      assert.ok(scraped.contentType?.includes('text/plain'));
      assert.equal((await memory.inject({ method: 'GET', path: '/infra/live' })).status, 404);
    } finally {
      await lifecycle.stop();
    }
  });
});
