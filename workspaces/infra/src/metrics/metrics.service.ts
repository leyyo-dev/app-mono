import { CommonConfig, config, DeveloperError, systemInfo, testResets } from '@leyyo/core';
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
