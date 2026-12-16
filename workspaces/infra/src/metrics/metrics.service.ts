import {
  CommonConfig,
  config,
  DeveloperError,
  systemInfo,
  testResets,
  type MetricHistogramSample,
  type MetricLabels,
  type MetricSnapshot,
} from '@leyyo/core';
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
  type CounterConfiguration,
  type GaugeConfiguration,
  type HistogramConfiguration,
} from '@prometheus-io/client';
import { InfraConfig } from '../config/infra.config.ts';
/**
 * Business metrics of the service, on a registry of its own; the global registry of
 * `@prometheus-io/client` is never touched. The infra endpoints and the lifecycle use the shared instance, `metrics`.
 */
export interface MetricsService {
  /** The media type of {@link MetricsService.render}. */
  readonly contentType: string;
  /**
   * Adds the `service` and `env` labels to every metric and, unless `INFRA_COLLECT_DEFAULT_METRICS`
   * is off, the Node.js process metrics. The lifecycle does it once the config is loaded.
   */
  start(): void;
  /**
   * The metrics in the Prometheus text format.
   * @see Prometheus exposition format
   */
  render(): Promise<string>;
  /**
   * Every metric as it is now (`metricFactory.collect()` of `@leyyo/core`): counters and gauges
   * with their values, histograms with their buckets, counts and sums, cumulative since the
   * process started; summaries are left out. The labels carry the default `service` and `env`.
   */
  collect(): Promise<readonly MetricSnapshot[]>;
  /**
   * A counter, e.g. `orders_created_total`.
   * @throws {DeveloperError} `leyyo.infra.metrics.duplicate` when the name is taken.
   */
  createCounter<T extends string>(config: Omit<CounterConfiguration<T>, 'registers'>): Counter<T>;
  /**
   * A gauge.
   * @throws {DeveloperError} `leyyo.infra.metrics.duplicate` when the name is taken.
   */
  createGauge<T extends string>(config: Omit<GaugeConfiguration<T>, 'registers'>): Gauge<T>;
  /**
   * A histogram; durations in seconds (`_seconds`).
   * @throws {DeveloperError} `leyyo.infra.metrics.duplicate` when the name is taken.
   */
  createHistogram<T extends string>(
    config: Omit<HistogramConfiguration<T>, 'registers'>,
  ): Histogram<T>;
  /**
   * Forgets every metric and the start, so the next application of a test creates its metrics
   * again; the HTTP server forgets its own at the same reset. Only for tests.
   */
  $testReset(): void;
}

class MetricsServiceImpl implements MetricsService {
  /** The `@prometheus-io/client` registry the metrics are kept in. */
  private readonly _registry = new Registry();
  private _isStarted = false;

  get contentType(): string {
    return this._registry.contentType;
  }

  start(): void {
    if (this._isStarted) {
      return;
    }
    this._isStarted = true;
    this._registry.setDefaultLabels({
      env: config.get(CommonConfig).deployEnv,
      service: systemInfo.serviceName ?? 'unknown',
    });
    if (config.get(InfraConfig).collectDefaultMetrics) {
      collectDefaultMetrics({ register: this._registry });
    }
  }

  render(): Promise<string> {
    return this._registry.metrics();
  }

  async collect(): Promise<readonly MetricSnapshot[]> {
    const snapshots: MetricSnapshot[] = [];
    for (const metric of await this._registry.getMetricsAsJSON()) {
      const values = metric.values as readonly {
        value: number;
        labels: Readonly<Record<string, string | number | undefined>>;
        metricName?: string;
      }[];
      if (metric.type === 'counter' || metric.type === 'gauge') {
        snapshots.push({
          kind: metric.type,
          name: metric.name,
          help: metric.help,
          samples: values.map((v) => ({ labels: this._labelsOf(v.labels), value: v.value })),
        });
      } else if (metric.type === 'histogram') {
        snapshots.push({
          kind: 'histogram',
          name: metric.name,
          help: metric.help,
          samples: this._histogramOf(metric.name, values),
        });
      }
    }
    return snapshots;
  }

  /** The series of a histogram from its `_bucket`, `_sum` and `_count` values. */
  private _histogramOf(
    name: string,
    values: readonly {
      value: number;
      labels: Readonly<Record<string, string | number | undefined>>;
      metricName?: string;
    }[],
  ): MetricHistogramSample[] {
    const series = new Map<
      string,
      { labels: MetricLabels; count: number; sum: number; buckets: [number, number][] }
    >();
    for (const v of values) {
      const { le, ...rest } = v.labels;
      const labels = this._labelsOf(rest);
      const key = JSON.stringify(Object.entries(labels).sort());
      let one = series.get(key);
      if (one === undefined) {
        one = { labels, count: 0, sum: 0, buckets: [] };
        series.set(key, one);
      }
      if (v.metricName === `${name}_sum`) {
        one.sum = v.value;
      } else if (v.metricName === `${name}_count`) {
        one.count = v.value;
      } else if (v.metricName === `${name}_bucket` && le !== '+Inf' && le !== undefined) {
        one.buckets.push([Number(le), v.value]);
      }
    }
    return [...series.values()].map((one) => {
      const sorted = one.buckets.sort((a, b) => a[0] - b[0]);
      // Prometheus counts a bucket with every value below its bound; OTLP each on its own.
      const cumulative = [...sorted.map((b) => b[1]), one.count];
      return {
        labels: one.labels,
        count: one.count,
        sum: one.sum,
        bounds: sorted.map((b) => b[0]),
        bucketCounts: cumulative.map(
          (c, index) => c - (index === 0 ? 0 : (cumulative[index - 1] ?? 0)),
        ),
      };
    });
  }

  /** The labels as text. */
  private _labelsOf(given: Readonly<Record<string, string | number | undefined>>): MetricLabels {
    const labels: Record<string, string> = {};
    for (const [name, value] of Object.entries(given)) {
      if (value !== undefined) {
        labels[name] = String(value);
      }
    }
    return labels;
  }

  createCounter<T extends string>(config: Omit<CounterConfiguration<T>, 'registers'>): Counter<T> {
    this._claim(config.name);
    return new Counter<T>({ ...config, registers: [this._registry] });
  }

  createGauge<T extends string>(config: Omit<GaugeConfiguration<T>, 'registers'>): Gauge<T> {
    this._claim(config.name);
    return new Gauge<T>({ ...config, registers: [this._registry] });
  }

  createHistogram<T extends string>(
    config: Omit<HistogramConfiguration<T>, 'registers'>,
  ): Histogram<T> {
    this._claim(config.name);
    return new Histogram<T>({ ...config, registers: [this._registry] });
  }

  $testReset(): void {
    this._registry.clear();
    this._isStarted = false;
  }

  private _claim(name: string): void {
    if (this._registry.getSingleMetric(name) !== undefined) {
      throw new DeveloperError(
        'leyyo.infra.metrics.duplicate',
        `The metric ${name} is created twice`,
        {
          name,
          hint: 'A metric name is registered once per process; a second create would split its values or fail in the Prometheus client.',
          fix: `Create "${name}" once (e.g. a field of a singleton service) and share the instance, or give the second metric another name.`,
        },
      );
    }
  }
}

/** The metrics of the process: `metrics.createCounter({ name, help, labelNames })`. */
export const metrics: MetricsService = new MetricsServiceImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.app-infra.metrics', () => {
  metrics.$testReset();
});
