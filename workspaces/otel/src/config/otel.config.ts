import { Config, Field, Secret } from '@leyyo/core';
import type { OtelSampler } from '../otel-sampler.ts';

/**
 * Settings of the traces, under the names of the OpenTelemetry specification (`OTEL_*`), so the
 * Collector, the Kubernetes operator and the service read the same keys. The service name, its
 * version and its environment come from `systemInfo` and `CommonConfig` of `@leyyo/core`.
 * @see OpenTelemetry Specification
 */
@Config('leyyo.otel.OtelConfig', { prefix: 'OTEL' })
export class OtelConfig {
  /** Turns the traces off: no span is made or sent (`OTEL_SDK_DISABLED`). */
  @Field('boolean') sdkDisabled = false;
  /**
   * The OTLP endpoint of the Collector; traces go to `{endpoint}/v1/traces`
   * (`OTEL_EXPORTER_OTLP_ENDPOINT`).
   */
  @Field('leyyo.core.PlainText') exporterOtlpEndpoint = 'http://localhost:4318';
  /** The full URL of the traces, over the endpoint (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`). */
  @Field('leyyo.core.PlainText | undefined') exporterOtlpTracesEndpoint: string | undefined;
  /**
   * Headers sent with every export, `key=value` pairs separated by commas, e.g. an API key of a
   * vendor (`OTEL_EXPORTER_OTLP_HEADERS`).
   */
  @Field('leyyo.core.PlainText | undefined') @Secret() exporterOtlpHeaders: string | undefined;
  /** Which calls are traced (`OTEL_TRACES_SAMPLER`). */
  @Field('leyyo.otel.OtelSampler') tracesSampler: OtelSampler = 'parentbased_always_on';
  /** The ratio of the `traceidratio` samplers, from 0 to 1 (`OTEL_TRACES_SAMPLER_ARG`). */
  @Field('number') tracesSamplerArg = 1;
}
