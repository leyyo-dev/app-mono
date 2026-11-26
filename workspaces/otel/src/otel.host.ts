import {
  CommonConfig,
  config,
  ConfigValueError,
  Injectable,
  OnBootstrap,
  OnShutdown,
  systemInfo,
  tracing,
} from '@leyyo/core';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  BatchSpanProcessor,
  ParentBasedSampler,
  SimpleSpanProcessor,
  TraceIdRatioBasedSampler,
  TracerProvider,
  type Sampler,
  type SpanExporter,
} from '@opentelemetry/sdk-trace';
import { otelCallTracer } from './call-tracer.ts';
import { OtelConfig } from './config/otel.config.ts';
import { otelInstrumentations } from './instrumentations.ts';

/** How the spans reach the exporter. */
export interface OtelStartOptions {
  /** Each span as soon as it ends, instead of in batches; for tests. */
  readonly isImmediate?: boolean;
}

/**
 * Puts the traces into the lifecycle: when the application starts, the tracer provider of
 * OpenTelemetry with the OTLP exporter of `OtelConfig` becomes the global one and `tracing` of
 * `@leyyo/core` gets a span per call; when it stops, the spans left are sent.
 * @see OpenTelemetry Specification
 * @see OTLP
 */
@Injectable()
export class OtelHost {
  private _provider: TracerProvider | undefined;

  /** Starts the traces with the OTLP exporter, unless `OTEL_SDK_DISABLED` is set. */
  @OnBootstrap()
  start(): void {
    const settings = config.get(OtelConfig);
    if (settings.sdkDisabled) {
      return;
    }
    const url =
      settings.exporterOtlpTracesEndpoint ??
      `${settings.exporterOtlpEndpoint.replace(/\/+$/, '')}/v1/traces`;
    this.open(
      new OTLPTraceExporter({ url, headers: this._headersOf(settings.exporterOtlpHeaders) }),
    );
  }

  /**
   * Starts the traces with an exporter of the caller's (a test's `InMemorySpanExporter`); `start`
   * calls it with the OTLP exporter. Does nothing when they run already.
   */
  open(exporter: SpanExporter, options: OtelStartOptions = {}): void {
    if (this._provider !== undefined) {
      return;
    }
    const settings = config.get(OtelConfig);
    // Libraries loaded from here on; `--import @leyyo/app-otel/register` covers the earlier ones.
    otelInstrumentations.register();
    const common = config.get(CommonConfig);
    const name = systemInfo.serviceName ?? systemInfo.name ?? 'unknown-service';
    const resource = resourceFromAttributes({
      'service.name': name,
      ...(systemInfo.version === undefined ? {} : { 'service.version': systemInfo.version }),
      'service.instance.id':
        systemInfo.pid === undefined
          ? systemInfo.instance
          : `${systemInfo.instance}-${String(systemInfo.pid)}`,
      'deployment.environment.name': common.deployEnv,
      ...(systemInfo.hostname === undefined ? {} : { 'host.name': systemInfo.hostname }),
    });
    this._provider = new TracerProvider({
      resource,
      sampler: this._samplerOf(settings),
      spanProcessors: [
        options.isImmediate === true
          ? new SimpleSpanProcessor({ exporter })
          : new BatchSpanProcessor({ exporter }),
      ],
    });
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    // Only the trace context: the context fields travel in the baggage of `propagation` of the core.
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    trace.setGlobalTracerProvider(this._provider);
    tracing.use(otelCallTracer);
  }

  /** Sends the spans left and lets the globals of OpenTelemetry go. */
  @OnShutdown()
  async stop(): Promise<void> {
    const provider = this._provider;
    if (provider === undefined) {
      return;
    }
    this._provider = undefined;
    // The plugged tracer stays; without a provider its spans are no-ops.
    await provider.shutdown();
    trace.disable();
    propagation.disable();
    context.disable();
  }

  /** The sampler of `OTEL_TRACES_SAMPLER` and its ratio. */
  private _samplerOf(settings: OtelConfig): Sampler {
    const ratio = new TraceIdRatioBasedSampler(Math.min(Math.max(settings.tracesSamplerArg, 0), 1));
    switch (settings.tracesSampler) {
      case 'always_on':
        return new AlwaysOnSampler();
      case 'always_off':
        return new AlwaysOffSampler();
      case 'traceidratio':
        return ratio;
      case 'parentbased_always_off':
        return new ParentBasedSampler({ root: new AlwaysOffSampler() });
      case 'parentbased_traceidratio':
        return new ParentBasedSampler({ root: ratio });
      case 'parentbased_always_on':
        return new ParentBasedSampler({ root: new AlwaysOnSampler() });
    }
  }

  /**
   * The headers of `OTEL_EXPORTER_OTLP_HEADERS`: `key=value` pairs, values percent-encoded.
   * @throws {ConfigValueError} when a value is not valid percent-encoding; the error names the key
   * and the header, never the value (it may be a vendor's API key).
   */
  private _headersOf(text: string | undefined): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const pair of (text ?? '').split(',')) {
      const at = pair.indexOf('=');
      if (at > 0) {
        const name = pair.slice(0, at).trim();
        headers[name] = this._decode(name, pair.slice(at + 1).trim());
      }
    }
    return headers;
  }

  /** A percent-encoded header value of `OTEL_EXPORTER_OTLP_HEADERS`, decoded. */
  private _decode(header: string, value: string): string {
    try {
      return decodeURIComponent(value);
    } catch {
      // The native error is dropped on purpose: nothing of the value may reach the logs.
      throw new ConfigValueError({
        key: 'OTEL_EXPORTER_OTLP_HEADERS',
        header,
        problem: 'a header value is not valid percent-encoding',
        hint: 'The values of OTEL_EXPORTER_OTLP_HEADERS are percent-encoded (the OpenTelemetry spec); a lone % or a broken sequence cannot be read.',
        fix: `Percent-encode the value of the ${header} header in OTEL_EXPORTER_OTLP_HEADERS (% as %25, a space as %20).`,
      });
    }
  }
}
