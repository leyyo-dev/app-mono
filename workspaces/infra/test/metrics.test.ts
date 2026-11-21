import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError, getFqn, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  InfraController,
  InfraMetricsController,
  metrics,
  metricsAccess,
  MetricsService,
} from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  config.load({ sources: [testTool.source(values)] });
}

afterEach(() => {
  config.$testReset();
});

describe('[2.1] metrics', () => {
  test('[2.1.1] metrics are rendered in the Prometheus text format with the service and env labels', async () => {
    load({ DEPLOY_ENV: 'staging', INFRA_COLLECT_DEFAULT_METRICS: 'false' });
    const metrics = new MetricsService();
    const created = metrics.createCounter({
      name: 'orders_created_total',
      help: 'Number of created orders',
      labelNames: ['channel'],
    });
    metrics.start();
    created.inc({ channel: 'web' });
    const text = await metrics.render();
    assert.ok(metrics.contentType.includes('text/plain'));
    assert.ok(text.includes('orders_created_total{channel="web",env="staging",service='));
    assert.ok(!text.includes('process_cpu'));
  });

  test('[2.1.2] the process metrics are collected unless turned off', async () => {
    load();
    const metrics = new MetricsService();
    metrics.start();
    metrics.start();
    assert.ok((await metrics.render()).includes('process_cpu_user_seconds_total'));
  });

  test('[2.1.3] a metric name is taken once', () => {
    const metrics = new MetricsService();
    metrics.createGauge({ name: 'queue_size', help: 'Size of the queue' });
    const error = testTool.errorOf(() =>
      metrics.createHistogram({ name: 'queue_size', help: 'Again' }),
    );
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.infra.metrics.duplicate');
  });

  test('[2.1.4] without a token the metrics are closed, except locally and in development', async () => {
    const allowed = async (values: Record<string, unknown>): Promise<boolean> => {
      config.$testReset();
      load(values);
      return (await metricsAccess.check({ headers: {} })).isAllowed;
    };
    assert.equal(await allowed({ DEPLOY_ENV: 'production' }), false);
    assert.equal(await allowed({ DEPLOY_ENV: 'staging' }), false);
    assert.equal(await allowed({ DEPLOY_ENV: 'test' }), false);
    assert.equal(await allowed({ DEPLOY_ENV: 'development' }), true);
    assert.equal(await allowed({ DEPLOY_ENV: 'production', IS_LOCAL: 'true' }), true);
    testMatch.same(await metricsAccess.check({ headers: {} }), { isAllowed: true });
    config.$testReset();
    load({ DEPLOY_ENV: 'production' });
    testMatch.same(await metricsAccess.check({ headers: {} }), {
      isAllowed: false,
      challenge: 'Bearer',
    });
  });

  test('[2.1.5] the infra controllers have Leyyo FQNs, so a bulk request never reaches them', () => {
    assert.equal(getFqn(InfraController), 'leyyo.infra.InfraController');
    assert.equal(getFqn(InfraMetricsController), 'leyyo.infra.InfraMetricsController');
  });

  test('[2.1.6] the resets of a test forget the metrics, so the next application creates them again', async () => {
    const spec = { name: 'test_resets_total', help: 'Created twice', labelNames: [] };
    metrics.createCounter(spec);
    assert.equal(
      testTool.codeOf(() => metrics.createCounter(spec)),
      'leyyo.infra.metrics.duplicate',
    );
    await testResets.$testRun();
    assert.doesNotThrow(() => metrics.createCounter(spec));
  });
});
