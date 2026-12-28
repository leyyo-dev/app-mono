import { logger, metricFactory, type MetricLabels, type MetricSnapshot } from '@leyyo/core';
import { ValueType, type Attributes, type HrTime } from '@opentelemetry/api';
import { ExportResultCode, millisToHrTime } from '@opentelemetry/core';
import type { Resource } from '@opentelemetry/resources';
import {
  AggregationTemporality,
  DataPointType,
  type MetricData,
  type PushMetricExporter,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OtelMetrics'));

/** The labels every metric of `@leyyo/app-infra` carries; on OTLP they are resource attributes. */
const RESOURCE_LABELS: readonly string[] = Object.freeze(['service', 'env']);

/** The instrumentation scope of the exported metrics. */
const SCOPE = { name: '@leyyo/app-otel' };

/** How the metrics are exported. */
export interface OtelMetricsOptions {
  /** The resource of the service (its name, version, instance, environment). */
  readonly resource: Resource;
  /** Milliseconds between two exports; none on its own when `0` (a test calls `flush`). */
  readonly intervalMs: number;
  /** Where the metrics go, without credentials or query; for the warnings. */
  readonly endpoint?: string;
}

/**
 * Sends the metrics of the process over OTLP, next to the Prometheus endpoint of
 * `@leyyo/app-infra` (app-18): every interval it reads them (`metricFactory.collect()` of
 * `@leyyo/core`) and exports them as cumulative sums, gauges and histograms, so one registry
 * feeds both and no metric is defined twice. `OtelHost` opens it with `OTEL_METRICS_EXPORTER=otlp`.
 * @see OpenTelemetry Specification
 * @see OTLP
 */
export interface OtelMetrics {
  /** Whether an exporter is open. */
  readonly isOpen: boolean;
  /** Starts the exports with an exporter (the OTLP one, or a test's); nothing when one is open. */
  open(exporter: PushMetricExporter, options: OtelMetricsOptions): void;
  /**
   * Exports the metrics as they are now. A collector that cannot be reached is warned about once
   * until an export succeeds again; it never throws.
   */
  flush(): Promise<void>;
  /** Exports one last time and closes the exporter, within `limitMs`. */
  stop(limitMs: number): Promise<void>;
}

class OtelMetricsImpl implements OtelMetrics {
  private _exporter: PushMetricExporter | undefined;
  private _options: OtelMetricsOptions | undefined;
  private _timer: NodeJS.Timeout | undefined;
  private _isFailing = false;
  /** The start of the cumulative values: the start of the process. */
  private readonly _startTime: HrTime = millisToHrTime(performance.timeOrigin);

  get isOpen(): boolean {
    return this._exporter !== undefined;
  }

  open(exporter: PushMetricExporter, options: OtelMetricsOptions): void {
    if (this._exporter !== undefined) {
      return;
    }
    this._exporter = exporter;
    this._options = options;
    if (options.intervalMs > 0) {
      this._timer = setInterval(() => {
        void this.flush();
      }, options.intervalMs);
      this._timer.unref();
    }
  }

  async flush(): Promise<void> {
    const exporter = this._exporter;
    const options = this._options;
    if (exporter === undefined || options === undefined) {
      return;
    }
    let failure: unknown;
    try {
      const metrics = await metricFactory.collect();
      const result = await new Promise<{ code: ExportResultCode; error?: Error }>((resolve) => {
        exporter.export(this._resourceMetricsOf(metrics, options.resource), resolve);
      });
      failure = result.code === ExportResultCode.SUCCESS ? undefined : (result.error ?? 'failed');
    } catch (e) {
      failure = e;
    }
    if (failure === undefined) {
      if (this._isFailing) {
        this._isFailing = false;
        log.info('metrics reach the collector again', { endpoint: options.endpoint });
      }
      return;
    }
    if (!this._isFailing) {
      this._isFailing = true;
      log.warn(
        'metrics not exported: the collector cannot be reached',
        failure instanceof Error ? failure : undefined,
        { endpoint: options.endpoint },
      );
    }
  }

  async stop(limitMs: number): Promise<void> {
    const exporter = this._exporter;
    if (exporter === undefined) {
      return;
    }
    clearInterval(this._timer);
    this._timer = undefined;
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timed-out'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timed-out');
      }, limitMs);
      timer.unref();
    });
    const last = this.flush()
      .then(() => exporter.shutdown())
      .then(() => 'done' as const);
    try {
      if ((await Promise.race([last, timedOut])) === 'timed-out') {
        last.catch(() => undefined);
        log.warn('metrics not flushed: the collector did not answer in time', {
          endpoint: this._options?.endpoint,
          timeoutMs: limitMs,
        });
      }
    } catch (e) {
      log.warn('metrics exporter did not close', e instanceof Error ? e : undefined, {
        endpoint: this._options?.endpoint,
      });
    } finally {
      clearTimeout(timer);
      this._exporter = undefined;
      this._options = undefined;
      this._isFailing = false;
    }
  }

  /** The metrics as OTLP takes them: cumulative since the start of the process. */
  private _resourceMetricsOf(
    snapshots: readonly MetricSnapshot[],
    resource: Resource,
  ): ResourceMetrics {
    const endTime = millisToHrTime(Date.now());
    const times = { startTime: this._startTime, endTime };
    const metrics: MetricData[] = [];
    for (const snapshot of snapshots) {
      const descriptor = {
        name: snapshot.name,
        description: snapshot.help,
        unit: '',
        valueType: ValueType.DOUBLE,
      };
      const base = { descriptor, aggregationTemporality: AggregationTemporality.CUMULATIVE };
      if (snapshot.kind === 'histogram') {
        metrics.push({
          ...base,
          dataPointType: DataPointType.HISTOGRAM,
          dataPoints: snapshot.samples.map((s) => ({
            ...times,
            attributes: this._attributesOf(s.labels),
            value: {
              buckets: { boundaries: [...s.bounds], counts: [...s.bucketCounts] },
              sum: s.sum,
              count: s.count,
            },
          })),
        });
        continue;
      }
      const dataPoints = snapshot.samples.map((s) => ({
        ...times,
        attributes: this._attributesOf(s.labels),
        value: s.value,
      }));
      metrics.push(
        snapshot.kind === 'counter'
          ? { ...base, dataPointType: DataPointType.SUM, dataPoints, isMonotonic: true }
          : { ...base, dataPointType: DataPointType.GAUGE, dataPoints },
      );
    }
    return { resource, scopeMetrics: [{ scope: SCOPE, metrics }] };
  }

  /** The labels without those the resource carries. */
  private _attributesOf(labels: MetricLabels): Attributes {
    const attributes: Attributes = {};
    for (const [name, value] of Object.entries(labels)) {
      if (!RESOURCE_LABELS.includes(name)) {
        attributes[name] = value;
      }
    }
    return attributes;
  }
}

/** The OTLP export of the metrics of the process. */
export const otelMetrics: OtelMetrics = new OtelMetricsImpl();
