import {
  logger,
  type BaseError,
  type CallTracer,
  type HeaderBag,
  type TraceIds,
  type TraceSpan,
} from '@leyyo/core';
import {
  context,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Context,
  type Span,
  type TextMapGetter,
  type TextMapSetter,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

/** The name the spans of the calls are made under. */
const TRACER_NAME = '@leyyo/app-otel';

/** Context kinds whose calls come from another process. */
const SERVER_KINDS: ReadonlySet<string> = new Set(['http', 'graphql', 'grpc', 'ws']);
/** Context kinds whose calls are messages. */
const CONSUMER_KINDS: ReadonlySet<string> = new Set(['event']);

/** Reads the headers of a transport, which may hold lists. */
const getter: TextMapGetter<HeaderBag> = {
  keys: (carrier) => Object.keys(carrier),
  get: (carrier, key) => {
    const found: string | readonly string[] | undefined = Object.entries(carrier).find(
      ([k]) => k.toLowerCase() === key,
    )?.[1];
    return typeof found === 'string' ? found : found?.[0];
  },
};

/** Writes the headers of an outgoing call. */
const setter: TextMapSetter<Record<string, string>> = {
  set: (carrier, key, value) => {
    carrier[key] = value;
  },
};

/**
 * A call span of OpenTelemetry.
 * @see OpenTelemetry Specification
 */
class OtelTraceSpan implements TraceSpan {
  private _isEnded = false;

  constructor(
    private readonly _span: Span,
    private readonly _context: Context,
    private readonly _outer: Span | undefined,
  ) {}

  within<R>(fn: () => R): R {
    return context.with(this._context, fn);
  }

  end(
    attributes: Readonly<Record<string, string | number | boolean | readonly string[]>>,
    error?: BaseError,
  ): void {
    if (this._isEnded) {
      return;
    }
    this._isEnded = true;
    this._span.setAttributes(attributes);
    const method = attributes['http.request.method'];
    const route = attributes['http.route'];
    if (typeof method === 'string' && typeof route === 'string') {
      const name = `${method} ${route}`;
      this._span.updateName(name);
      // The server span of the HTTP instrumentation knows the path only; the route is ours.
      this._outer?.setAttribute('http.route', route);
      this._outer?.updateName(name);
    }
    if (error !== undefined) {
      // The tracing backend is an exit like a log line: the message as the log writes it, a
      // template filled with the masked params, credentials replaced; never `error.message`.
      const message = this._maskedMessage(error);
      this._span.recordException({ name: error.name, message });
      // A refused call (4xx) is the caller's mistake, not a failure of the service.
      const status = error.params['$status'];
      if (typeof status !== 'number' || status >= 500) {
        this._span.setStatus({ code: SpanStatusCode.ERROR, message });
      }
    }
    this._span.end();
  }

  /** The message of an error masked by the core's log mask (`logger.mask`). */
  private _maskedMessage(error: BaseError): string {
    const masked = logger.mask(error) as { message?: unknown } | string;
    return typeof masked === 'object' && typeof masked.message === 'string'
      ? masked.message
      : '[Redacted]';
  }
}

/**
 * The tracer `@leyyo/app-otel` plugs into `tracing` of the core: the span of a call through the
 * global tracer provider, the W3C trace context in the headers.
 */
class OtelCallTracer implements CallTracer {
  private readonly _propagator = new W3CTraceContextPropagator();

  start(name: string, kind: string, parent: unknown): TraceSpan {
    const active = context.active();
    const outer = trace.getSpan(active);
    // A span of an instrumentation below the transport (the HTTP server span) is the parent; it
    // already continues the caller's trace. Else the caller's context read from the headers.
    const base = outer !== undefined || !this._isContext(parent) ? active : parent;
    const spanKind =
      outer !== undefined
        ? SpanKind.INTERNAL
        : SERVER_KINDS.has(kind)
          ? SpanKind.SERVER
          : CONSUMER_KINDS.has(kind)
            ? SpanKind.CONSUMER
            : SpanKind.INTERNAL;
    const span = trace.getTracer(TRACER_NAME).startSpan(name, { kind: spanKind }, base);
    return new OtelTraceSpan(span, trace.setSpan(base, span), outer);
  }

  inject(headers: Record<string, string>): void {
    this._propagator.inject(context.active(), headers, setter);
  }

  extract(headers: HeaderBag): unknown {
    const found = this._propagator.extract(ROOT_CONTEXT, headers, getter);
    return trace.getSpanContext(found) === undefined ? undefined : found;
  }

  activeIds(): TraceIds | undefined {
    const span = trace.getActiveSpan()?.spanContext();
    if (span === undefined || !trace.isSpanContextValid(span)) {
      return undefined;
    }
    return { traceId: span.traceId, spanId: span.spanId };
  }

  /** Whether a value is a context of OpenTelemetry. */
  private _isContext(value: unknown): value is Context {
    return (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as Partial<Context>).getValue === 'function'
    );
  }
}

/** The tracer of the calls; `OtelHost` plugs it into `tracing` of `@leyyo/core`. */
export const otelCallTracer: CallTracer = new OtelCallTracer();
