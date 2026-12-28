import { Config, Field, Secret, TransportInsecureConfig } from '@leyyo/core';
import type { OtelMetricsExporter } from '../otel-metrics-exporter.ts';
import type { OtelSampler } from '../otel-sampler.ts';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Settings of the traces and the metrics, under the names of the OpenTelemetry specification (`OTEL_*`), so the
 * Collector, the Kubernetes operator and the service read the same keys. The service name, its
 * version and its environment come from `systemInfo` and `CommonConfig` of `@leyyo/core`.
 * @see OpenTelemetry Specification
 */
@Config(FQN, { prefix: 'OTEL' })
export class OtelConfig {
  /** Turns the traces off: no span is made or sent (`OTEL_SDK_DISABLED`). */
  @Field('boolean')
  sdkDisabled = false;
  /**
   * The OTLP endpoint of the Collector; traces go to `{endpoint}/v1/traces`
   * (`OTEL_EXPORTER_OTLP_ENDPOINT`).
   */
  @Field('leyyo.core.PlainText')
  exporterOtlpEndpoint = 'http://localhost:4318';
  /** The full URL of the traces, over the endpoint (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`). */
  @Field('leyyo.core.PlainText | undefined')
  exporterOtlpTracesEndpoint: string | undefined;
  /**
   * Headers sent with every export, `key=value` pairs separated by commas, e.g. an API key of a
   * vendor (`OTEL_EXPORTER_OTLP_HEADERS`).
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  exporterOtlpHeaders: string | undefined;
  /**
   * `OTEL_INSECURE_REASON` (a Leyyo key, not one of the specification): the exception from the
   * transport policy of `@leyyo/core` (common-1660) for a plain `http://` endpoint off loopback,
   * with its reason. Without it such an endpoint is refused at start: the headers above (a vendor's
   * API key) and the spans would cross the network in plain text.
   */
  @Field(TransportInsecureConfig)
  insecure!: TransportInsecureConfig;
  /**
   * Milliseconds an export may take, its retries included, 10 seconds by default
   * (`OTEL_EXPORTER_OTLP_TIMEOUT`). It bounds the last flush at the stop too, so a collector that
   * does not answer never holds the shutdown longer.
   */
  @Field('number')
  exporterOtlpTimeout = 10_000;
  /** The time limit of the traces, over the one above (`OTEL_EXPORTER_OTLP_TRACES_TIMEOUT`). */
  @Field('number | undefined')
  exporterOtlpTracesTimeout: number | undefined;
  /** Which calls are traced (`OTEL_TRACES_SAMPLER`). */
  @Field('leyyo.otel.OtelSampler')
  tracesSampler: OtelSampler = 'parentbased_always_on';
  /** The ratio of the `traceidratio` samplers, from 0 to 1 (`OTEL_TRACES_SAMPLER_ARG`). */
  @Field('number')
  tracesSamplerArg = 1;
  /**
   * Sends the metrics over OTLP too (`otlp`), next to the Prometheus endpoint of
   * `@leyyo/app-infra`, which stays (`OTEL_METRICS_EXPORTER`). `none` by default, unlike the
   * specification's `otlp`: a service exports its metrics only when it is told to, so an
   * application that only traces sends no metrics to a Collector that does not take them.
   */
  @Field('leyyo.otel.OtelMetricsExporter')
  metricsExporter: OtelMetricsExporter = 'none';
  /** The full URL of the metrics, over the endpoint (`OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`). */
  @Field('leyyo.core.PlainText | undefined')
  exporterOtlpMetricsEndpoint: string | undefined;
  /** The time limit of the metrics, over the common one (`OTEL_EXPORTER_OTLP_METRICS_TIMEOUT`). */
  @Field('number | undefined')
  exporterOtlpMetricsTimeout: number | undefined;
  /** Milliseconds between two exports of the metrics, 60 seconds by default (`OTEL_METRIC_EXPORT_INTERVAL`). */
  @Field('number')
  metricExportInterval = 60_000;
}
