import { afterEach, describe, expect, it } from 'vitest';
import { config, DeveloperError, getFqn, type ConfigSource } from '@leyyo/core';
import {
  InfraController,
  InfraMetricsController,
  metricsAccess,
  MetricsService,
} from '@leyyo/app-infra';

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

  it('[2.1.4] without a token the metrics are closed, except locally and in development', async () => {
    const allowed = async (values: Record<string, unknown>): Promise<boolean> => {
      config.$testReset();
      load(values);
      return (await metricsAccess.check({ headers: {} })).isAllowed;
    };
    expect(await allowed({ DEPLOY_ENV: 'production' })).toBe(false);
    expect(await allowed({ DEPLOY_ENV: 'staging' })).toBe(false);
    expect(await allowed({ DEPLOY_ENV: 'test' })).toBe(false);
    expect(await allowed({ DEPLOY_ENV: 'development' })).toBe(true);
    expect(await allowed({ DEPLOY_ENV: 'production', IS_LOCAL: 'true' })).toBe(true);
    expect(await metricsAccess.check({ headers: {} })).toEqual({ isAllowed: true });
    config.$testReset();
    load({ DEPLOY_ENV: 'production' });
    expect(await metricsAccess.check({ headers: {} })).toEqual({
      isAllowed: false,
      challenge: 'Bearer',
    });
  });

  it('[2.1.5] the infra controllers have Leyyo FQNs, so a bulk request never reaches them', () => {
    expect(getFqn(InfraController)).toBe('leyyo.infra.InfraController');
    expect(getFqn(InfraMetricsController)).toBe('leyyo.infra.InfraMetricsController');
  });
});
