import { afterEach, describe, expect, it } from 'vitest';
import { config, DeveloperError, type ConfigSource } from '@leyyo/core';
import { MetricsService } from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  const source: ConfigSource = {
    name: 'test',
    keys: () => Object.keys(values),
    get: (key) => values[key],
  };
  config.load({ sources: [source] });
}

afterEach(() => {
  config.$testReset();
});

describe('[2.1] metrics', () => {
  it('[2.1.1] metrics are rendered in the Prometheus text format with the service and env labels', async () => {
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
    expect(metrics.contentType).toContain('text/plain');
    expect(text).toContain('orders_created_total{channel="web",env="staging",service=');
    expect(text).not.toContain('process_cpu');
  });

  it('[2.1.2] the process metrics are collected unless turned off', async () => {
    load();
    const metrics = new MetricsService();
    metrics.start();
    metrics.start();
    expect(await metrics.render()).toContain('process_cpu_user_seconds_total');
  });

  it('[2.1.3] a metric name is taken once', () => {
    const metrics = new MetricsService();
    metrics.createGauge({ name: 'queue_size', help: 'Size of the queue' });
    let error: unknown;
    try {
      metrics.createHistogram({ name: 'queue_size', help: 'Again' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DeveloperError);
    expect((error as DeveloperError).code).toBe('leyyo.infra.metrics.duplicate');
  });
});
