import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { metricFactory, testResets, type MetricSnapshot } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { ExportResultCode } from '@opentelemetry/core';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import { otelMetrics } from '@leyyo/app-otel';

const resource = resourceFromAttributes({ 'service.name': 'orders' });

/** Plugs a metrics backend that answers `collect` with the snapshots. */
function plug(snapshots: readonly MetricSnapshot[]): void {
  const noop = { inc: () => undefined, dec: () => undefined, observe: () => undefined };
  metricFactory.use({
    createCounter: () => noop,
    createHistogram: () => noop,
    createGauge: () => noop,
    collect: () => Promise.resolve(snapshots),
  });
}

afterEach(async () => {
  await otelMetrics.stop(1_000);
  await testResets.$testRun();
});

describe('otelMetrics', () => {
  test('[app-t214] exports the registry as cumulative sums, gauges and histograms', async () => {
    plug([
      {
        kind: 'counter',
        name: 'jobs_total',
        help: 'Jobs',
        samples: [{ labels: { service: 'orders', env: 'test', queue: 'mail' }, value: 3 }],
      },
      { kind: 'gauge', name: 'carts', help: 'Open', samples: [{ labels: {}, value: 2 }] },
      {
        kind: 'histogram',
        name: 'jobs_duration_seconds',
        help: 'Took',
        samples: [{ labels: {}, count: 3, sum: 5.55, bounds: [0.1, 1], bucketCounts: [1, 1, 1] }],
      },
    ]);
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    otelMetrics.open(exporter, { resource, intervalMs: 0 });
    await otelMetrics.flush();
    const [exported] = exporter.getMetrics();
    const metrics = exported?.scopeMetrics[0]?.metrics ?? [];
    assert.deepEqual(
      metrics.map((m) => [m.descriptor.name, m.dataPointType, m.aggregationTemporality]),
      [
        ['jobs_total', DataPointType.SUM, AggregationTemporality.CUMULATIVE],
        ['carts', DataPointType.GAUGE, AggregationTemporality.CUMULATIVE],
        ['jobs_duration_seconds', DataPointType.HISTOGRAM, AggregationTemporality.CUMULATIVE],
      ],
    );
    // service and env are the resource on OTLP, not attributes of every point.
    testMatch.same(metrics[0]?.dataPoints[0]?.attributes, { queue: 'mail' });
    testMatch.like(metrics[2]?.dataPoints[0]?.value, {
      count: 3,
      sum: 5.55,
      buckets: { boundaries: [0.1, 1], counts: [1, 1, 1] },
    });
  });

  test('[app-t215] a collector that fails costs the export, never a throw, and stop closes it', async () => {
    plug([]);
    let calls = 0;
    let isShut = false;
    const failing: PushMetricExporter = {
      export: (_metrics, done) => {
        calls += 1;
        done({ code: ExportResultCode.FAILED, error: new TypeError('fetch failed') });
      },
      forceFlush: () => Promise.resolve(),
      shutdown: () => {
        isShut = true;
        return Promise.resolve();
      },
    };
    otelMetrics.open(failing, { resource, intervalMs: 0, endpoint: 'http://collector:4318' });
    await otelMetrics.flush();
    await otelMetrics.flush();
    await otelMetrics.stop(1_000);
    assert.equal(calls, 3);
    assert.equal(isShut, true);
    assert.equal(otelMetrics.isOpen, false);
  });
});
