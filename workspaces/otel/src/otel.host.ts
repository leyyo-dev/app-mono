import {
  asl,
  CommonConfig,
  config,
  ConfigValueError,
  DeveloperError,
  Injectable,
  logger,
  OnBootstrap,
  OnShutdown,
  systemInfo,
  tracing,
  transportPolicy,
  type HookCall,
} from '@leyyo/core';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes, type Resource } from '@opentelemetry/resources';
import { AggregationTemporalityPreference } from '@opentelemetry/exporter-metrics-otlp-http';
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
import { otelMetrics } from './otel-metrics.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('OtelHost'));

/** Share of the shutdown hook's time the last flush may take, so the hook never runs out. */
const FLUSH_SHARE_OF_HOOK = 0.9;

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
  /** Stops `asl.capture` from carrying the OpenTelemetry context (`asl.carry`). */
  private _uncarry: (() => void) | undefined;
  /** Whether the global propagator is the host's own, so the stop lets only that one go. */
  private _ownsPropagator = false;
  /** Where the spans go, without credentials or query; for the warning of a failed last flush. */
  private _endpoint: string | undefined;
  /** The time limit of an export (`OTEL_EXPORTER_OTLP_TIMEOUT`), read when the traces start. */
  private _timeoutMs = 10_000;

  /**
   * Starts the traces with the OTLP exporter, unless `OTEL_SDK_DISABLED` is set. Nothing connects
   * here: a collector that cannot be reached fails no start, the spans wait for the first export.
   * @throws {ConfigValueError} for a header value that is not percent-encoded or a time limit
   * that is not a positive number; {DeveloperError} `leyyo.core.transport.refused` for a plain
   * `http://` endpoint off loopback without `OTEL_INSECURE_REASON`,
   * `leyyo.core.transport.no-reason` for one with a blank reason in `staging` or `production`.
   */
  @OnBootstrap()
  start(): void {
    const settings = config.get(OtelConfig);
    if (settings.sdkDisabled) {
      return;
    }
    const url =
      settings.exporterOtlpTracesEndpoint ??
      `${settings.exporterOtlpEndpoint.replace(/\/+$/, '')}/v1/traces`;
    const timeoutMillis = this._timeoutOf(settings);
    const headers = this._headersOf(settings.exporterOtlpHeaders);
    // The default endpoint is this machine (a local Collector or agent); a remote one goes over
    // https, as the headers carry a vendor's key (common-1660).
    transportPolicy.check({
      kind: 'otlp',
      name: 'traces',
      address: url,
      tls: /^https:/i.test(url) ? 'verified' : 'none',
      hasCredentials: Object.keys(headers).length > 0,
      insecure: settings.insecure,
      setting:
        'OTEL_EXPORTER_OTLP_ENDPOINT (OTEL_EXPORTER_OTLP_TRACES_ENDPOINT), or OTEL_INSECURE_REASON',
    });
    const exporter = new OTLPTraceExporter({
      url,
      headers,
      timeoutMillis,
    });
    const isNew = this._provider === undefined;
    this.open(exporter);
    if (isNew) {
      this._endpoint = this._endpointOf(url);
    }
    if (settings.metricsExporter === 'otlp') {
      this._startMetrics(settings, headers);
    }
  }

  /**
   * Starts the OTLP export of the metrics (`OTEL_METRICS_EXPORTER=otlp`), next to the Prometheus
   * endpoint: the same registry, read every `OTEL_METRIC_EXPORT_INTERVAL`.
   * @throws {ConfigValueError} for an interval or a time limit that is not a positive number;
   * {DeveloperError} the refusals of the transport policy, as for the traces.
   */
  private _startMetrics(settings: OtelConfig, headers: Record<string, string>): void {
    const url =
      settings.exporterOtlpMetricsEndpoint ??
      `${settings.exporterOtlpEndpoint.replace(/\/+$/, '')}/v1/metrics`;
    const timeoutMillis = this._positiveOf(
      settings.exporterOtlpMetricsTimeout ?? settings.exporterOtlpTimeout,
      settings.exporterOtlpMetricsTimeout === undefined
        ? 'OTEL_EXPORTER_OTLP_TIMEOUT'
        : 'OTEL_EXPORTER_OTLP_METRICS_TIMEOUT',
    );
    const intervalMs = this._positiveOf(
      settings.metricExportInterval,
      'OTEL_METRIC_EXPORT_INTERVAL',
    );
    transportPolicy.check({
      kind: 'otlp',
      name: 'metrics',
      address: url,
      tls: /^https:/i.test(url) ? 'verified' : 'none',
      hasCredentials: Object.keys(headers).length > 0,
      insecure: settings.insecure,
      setting:
        'OTEL_EXPORTER_OTLP_ENDPOINT (OTEL_EXPORTER_OTLP_METRICS_ENDPOINT), or OTEL_INSECURE_REASON',
    });
    otelMetrics.open(
      new OTLPMetricExporter({
        url,
        headers,
        timeoutMillis,
        temporalityPreference: AggregationTemporalityPreference.CUMULATIVE,
      }),
      { resource: this._resource(), intervalMs, endpoint: this._endpointOf(url) },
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
    this._timeoutMs = this._timeoutOf(settings);
    // Libraries loaded from here on; `--import @leyyo/app-otel/register` covers the earlier ones.
    otelInstrumentations.register();
    this._provider = new TracerProvider({
      resource: this._resource(),
      sampler: this._samplerOf(settings),
      spanProcessors: [
        options.isImmediate === true
          ? new SimpleSpanProcessor({ exporter })
          : new BatchSpanProcessor({ exporter }),
      ],
    });
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    // Work the core runs later in a call's context (the error answer, the writer of an HTTP
    // answer) keeps the span of that call: `asl.capture` takes only the core's own store.
    this._uncarry = asl.carry({
      capture: () => context.active(),
      run: (value, work) => context.with(value, work),
    });
    // Only the trace context: the context fields travel in the baggage of `propagation` of the core.
    // A propagator the application set before the start (B3, a cloud's own header) stays: the
    // tracer and the instrumentations read and write the format it names.
    this._ownsPropagator =
      propagation.fields().length === 0 &&
      propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    trace.setGlobalTracerProvider(this._provider);
    tracing.use(otelCallTracer);
  }

  /** The resource of the service: its name, version, instance, environment and host. */
  private _resource(): Resource {
    const common = config.get(CommonConfig);
    const name = systemInfo.serviceName ?? systemInfo.name ?? 'unknown-service';
    return resourceFromAttributes({
      'service.name': name,
      ...(systemInfo.version === undefined ? {} : { 'service.version': systemInfo.version }),
      'service.instance.id':
        systemInfo.pid === undefined
          ? systemInfo.instance
          : `${systemInfo.instance}-${String(systemInfo.pid)}`,
      'deployment.environment.name': common.deployEnv,
      ...(systemInfo.hostname === undefined ? {} : { 'host.name': systemInfo.hostname }),
    });
  }

  /**
   * Sends the spans left and lets the globals of OpenTelemetry go. A collector that cannot be
   * reached or does not answer within `OTEL_EXPORTER_OTLP_TIMEOUT` (and within the hook's own
   * time) costs the spans left, never the stop: it is logged once at `warn`, with the endpoint and
   * the cause, and the stop succeeds.
   * @param call The shutdown hook's call; its time limit caps the last flush.
   * @throws {Error} a programming error of the exporter or the processor (a `TypeError`, a
   * `DeveloperError`, ...), as before.
   */
  @OnShutdown()
  async stop(call?: HookCall): Promise<void> {
    const limitMs =
      call === undefined
        ? this._timeoutMs
        : Math.min(this._timeoutMs, Math.floor(call.timeoutMs * FLUSH_SHARE_OF_HOOK));
    // The metrics and the spans flush side by side, each within the limit.
    const metrics = otelMetrics.stop(limitMs);
    const provider = this._provider;
    if (provider === undefined) {
      await metrics;
      return;
    }
    this._provider = undefined;
    try {
      await metrics;
      // The plugged tracer stays; without a provider its spans are no-ops.
      await this._shutdownWithin(provider, limitMs);
    } finally {
      this._endpoint = undefined;
      this._uncarry?.();
      this._uncarry = undefined;
      trace.disable();
      if (this._ownsPropagator) {
        this._ownsPropagator = false;
        propagation.disable();
      }
      context.disable();
    }
  }

  /**
   * Shuts the provider down within `limitMs`. A collector that is not there (a refused or reset
   * connection, an unknown host, an error status, a time out) is warned about; a bug is thrown.
   */
  private async _shutdownWithin(provider: TracerProvider, limitMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timed-out'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timed-out');
      }, limitMs);
      timer.unref();
    });
    const shutdown = provider.shutdown().then(() => 'done' as const);
    try {
      if ((await Promise.race([shutdown, timedOut])) === 'timed-out') {
        // What the flush still does after the limit belongs to nobody; it must not surface later.
        shutdown.catch(() => undefined);
        log.warn('traces not flushed: the collector did not answer in time', {
          endpoint: this._endpoint,
          timeoutMs: limitMs,
        });
      }
    } catch (e) {
      if (this._isBug(e)) {
        throw e;
      }
      log.warn('traces not flushed: the collector cannot be reached', e, {
        endpoint: this._endpoint,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Whether a failure of the last flush is a bug of the code (thrown on) rather than a collector
   * that is not there (warned about): a `DeveloperError` or a native error class that only code
   * makes, unless it carries the system code of a network failure (a `fetch` that failed is a
   * `TypeError` whose cause is `ECONNREFUSED`).
   */
  private _isBug(e: unknown): boolean {
    if (e instanceof DeveloperError) {
      return true;
    }
    const isCodeError =
      e instanceof TypeError ||
      e instanceof ReferenceError ||
      e instanceof RangeError ||
      e instanceof SyntaxError ||
      e instanceof EvalError;
    return isCodeError && !this._isNetworkError(e) && !this._isNetworkError(e.cause);
  }

  /** Whether `e` is a system error of the network (`ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`...). */
  private _isNetworkError(e: unknown): boolean {
    if (typeof e !== 'object' || e === null || !('code' in e)) {
      return false;
    }
    return typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code);
  }

  /**
   * The time limit of an export: `OTEL_EXPORTER_OTLP_TRACES_TIMEOUT`, else
   * `OTEL_EXPORTER_OTLP_TIMEOUT`.
   * @throws {ConfigValueError} when it is not a positive number.
   */
  private _timeoutOf(settings: OtelConfig): number {
    const isTraces = settings.exporterOtlpTracesTimeout !== undefined;
    return this._positiveOf(
      settings.exporterOtlpTracesTimeout ?? settings.exporterOtlpTimeout,
      isTraces ? 'OTEL_EXPORTER_OTLP_TRACES_TIMEOUT' : 'OTEL_EXPORTER_OTLP_TIMEOUT',
    );
  }

  /**
   * A number of milliseconds from 1 to 2147483647 (what a timer takes).
   * @throws {ConfigValueError} for another value, named by its key.
   */
  private _positiveOf(value: number, key: string): number {
    if (Number.isFinite(value) && value > 0 && value <= 2_147_483_647) {
      return value;
    }
    const isInterval = key === 'OTEL_METRIC_EXPORT_INTERVAL';
    throw new ConfigValueError({
      key,
      value,
      problem: isInterval
        ? 'the interval of the metric exports is not a positive number of milliseconds'
        : 'the time limit of an export is not a positive number of milliseconds',
      hint: isInterval
        ? 'The metrics are read and sent every interval.'
        : 'The OTLP exporter waits at most this long for an export, its retries included, and the last flush at the stop as long.',
      fix: isInterval
        ? `Set ${key} to milliseconds from 1 to 2147483647 (60000 by default).`
        : `Set ${key} to milliseconds from 1 to 2147483647 (10000 by default).`,
    });
  }

  /** The URL of the traces without credentials, query or fragment, safe to log. */
  private _endpointOf(url: string): string {
    try {
      const parsed = new URL(url);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      // The exporter took the text as it is; only the part before a query may reach the logs.
      return url.replace(/[?#].*$/, '').replace(/\/\/[^/@]*@/, '//');
    }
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
