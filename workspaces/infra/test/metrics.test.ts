import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError, getFqn, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  InfraController,
  InfraMetricsController,
  metrics,
  metricsAccess,
  prometheus,
} from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  config.load({ sources: [testTool.source(values)] });
}

afterEach(() => {
  metrics.$testReset();
  config.$testReset();
});

describe('metrics', () => {
  test('[app-t121] metrics are rendered in the Prometheus text format with the service and env labels', async () => {
    load({ DEPLOY_ENV: 'staging', INFRA_COLLECT_DEFAULT_METRICS: 'false' });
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

  test('[app-t213] collect gives counters, gauges and histograms with buckets on their own', async () => {
    load({ DEPLOY_ENV: 'staging', INFRA_COLLECT_DEFAULT_METRICS: 'false' });
    metrics.start();
    metrics.createCounter({ name: 'jobs_total', help: 'Jobs', labelNames: [] }).inc(3);
    const took = metrics.createHistogram({
      name: 'jobs_duration_seconds',
      help: 'Took',
      labelNames: ['queue'],
      buckets: [0.1, 1],
    });
    for (const value of [0.05, 0.5, 5]) {
      took.observe({ queue: 'mail' }, value);
    }
    const [counter, histogram] = await metrics.collect();
    testMatch.like(counter, { kind: 'counter', name: 'jobs_total', samples: [{ value: 3 }] });
    assert.equal(counter?.samples[0]?.labels['env'], 'staging');
    testMatch.like(histogram, {
      kind: 'histogram',
      samples: [{ count: 3, sum: 5.55, bounds: [0.1, 1], bucketCounts: [1, 1, 1] }],
    });
    assert.equal(histogram?.samples[0]?.labels['queue'], 'mail');
  });

  test('[app-t122] the process metrics are collected unless turned off', async () => {
    load();
    metrics.start();
    metrics.start();
    assert.ok((await metrics.render()).includes('process_cpu_user_seconds_total'));
  });

  test('[app-t123] a metric name is taken once', () => {
    metrics.createGauge({ name: 'queue_size', help: 'Size of the queue' });
    const error = testTool.errorOf(() =>
      metrics.createHistogram({ name: 'queue_size', help: 'Again' }),
    );
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.infra.metrics.duplicate');
  });

  test('[app-t124] without a token the metrics are closed, except locally and in development', async () => {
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

  test('[app-t125] the infra controllers have Leyyo FQNs, so a bulk request never reaches them', () => {
    assert.equal(getFqn(InfraController), 'leyyo.infra.InfraController');
    assert.equal(getFqn(InfraMetricsController), 'leyyo.infra.InfraMetricsController');
  });

  test('[app-t126] the resets of a test forget the metrics, so the next application creates them again', async () => {
    const spec = { name: 'test_resets_total', help: 'Created twice', labelNames: [] };
    metrics.createCounter(spec);
    assert.equal(
      testTool.codeOf(() => metrics.createCounter(spec)),
      'leyyo.infra.metrics.duplicate',
    );
    await testResets.$testRun();
    assert.doesNotThrow(() => metrics.createCounter(spec));
  });

  test('[app-t189] the Prometheus client is @prometheus-io/client: text exposition, a summary through `prometheus`, the event loop utilization', async () => {
    load({ DEPLOY_ENV: 'staging' });
    metrics.start();
    const registry = new prometheus.Registry();
    const summary = new prometheus.Summary({
      name: 'job_duration_seconds',
      help: 'Duration of a job',
      registers: [registry],
    });
    summary.observe(0.5);
    assert.ok((await registry.metrics()).includes('job_duration_seconds_count 1'));
    assert.equal(metrics.contentType, prometheus.Registry.PROMETHEUS_CONTENT_TYPE);
    assert.ok((await metrics.render()).includes('nodejs_eventloop_utilization_histogram'));
  });
});
