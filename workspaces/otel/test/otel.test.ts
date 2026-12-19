import { afterEach, describe, onTestFinished, test } from 'vitest';
import { createServer, type Socket } from 'node:net';
import { strict as assert } from 'node:assert';
import {
  asl,
  BaseError,
  compileHandler,
  config,
  ConfigValueError,
  Container,
  defineAslRules,
  defineEndpoint,
  defineHost,
  Field,
  logger,
  Output,
  Pii,
  propagation,
  Secret,
  testResets,
  tracing,
  transportPolicy,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  context,
  propagation as otelPropagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  TraceFlags,
  type TextMapPropagator,
} from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { OtelConfig, OtelHost, otelInstrumentations } from '@leyyo/app-otel';

class Card {
  @Field('leyyo.core.PlainText')
  @Pii({ mask: 'full' })
  holder!: string;
  @Field('leyyo.core.PlainText')
  @Secret()
  cvc!: string;
}

const hostDef = defineHost({ fqn: 'otel-test.Controller', context: 'http' });
const Controller = hostDef.factory(() => hostDef.decorate());
const routeDef = defineEndpoint<string>({ fqn: 'otel-test.Route', context: 'http' });
const Route = routeDef.factory((path: string) => routeDef.decorate(path));

const call = defineAslRules<{ method: string; route: string; userId: string }>('otel-test.Call', {
  method: { type: 'leyyo.core.PlainText', attribute: 'http.request.method' },
  route: { type: 'leyyo.core.PlainText', attribute: 'http.route' },
  // Personal data is never a span attribute; @leyyo/core refuses pii with attribute.
  userId: { type: 'leyyo.core.PlainText', pii: true },
});

const outgoing: Record<string, string>[] = [];

@Controller()
class OrderController {
  @Route('/orders/:orderId')
  @Output('string')
  get(): string {
    call.setAll({ method: 'GET', route: '/orders/:orderId', userId: 'u-1' });
    logger.named('otel-test').info('reading the order');
    const headers: Record<string, string> = {};
    propagation.toHeaders(headers);
    outgoing.push(headers);
    return 'order';
  }

  @Route('/locked')
  locked(): never {
    throw new BaseError('Order is locked', { $status: 409 });
  }

  @Route('/broken')
  broken(): never {
    throw new BaseError('Database is gone', { $status: 503 });
  }

  @Route('/leaky')
  leaky(): never {
    const card = Object.assign(new Card(), { holder: 'Ada Corvelli', cvc: 'cvc-77431' });
    // The DTO itself as the params, so its class masks them; no status is a failure (500).
    throw new BaseError(
      'Card of {{holder}} with {{cvc}} refused',
      card as unknown as Record<string, unknown>,
    );
  }
}

function plan(member: string) {
  return compileHandler(OrderController, member, {
    container: new Container({ classes: [OrderController] }),
  });
}

function load(values: Record<string, unknown> = {}): void {
  config.load({ sources: [testTool.source(values)] });
}

const CALLER_TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const CALLER_SPAN = '00f067aa0ba902b7';

let host: OtelHost | undefined;

/** Starts the traces with an exporter in memory, each span sent as soon as it ends. */
function open(): InMemorySpanExporter {
  load();
  const exporter = new InMemorySpanExporter();
  host = new OtelHost();
  host.open(exporter, { isImmediate: true });
  return exporter;
}

afterEach(async () => {
  await host?.stop();
  host = undefined;
  outgoing.length = 0;
  await testResets.$testRun();
});

describe('OtelConfig', () => {
  test('[app-t136] reads the keys of the OpenTelemetry specification, with defaults', () => {
    load({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318',
      OTEL_TRACES_SAMPLER: 'parentbased_traceidratio',
      OTEL_TRACES_SAMPLER_ARG: '0.25',
    });
    testMatch.like(config.get(OtelConfig), {
      sdkDisabled: false,
      exporterOtlpEndpoint: 'http://collector:4318',
      exporterOtlpTracesEndpoint: undefined,
      tracesSampler: 'parentbased_traceidratio',
      tracesSamplerArg: 0.25,
    });
  });

  test('[app-t137] an unknown sampler is refused', () => {
    assert.throws(() => {
      load({ OTEL_TRACES_SAMPLER: 'sometimes' });
      config.get(OtelConfig);
    });
  });
});

describe('spans of the calls', () => {
  test('[app-t138] a call is a server span named after its method and route, child of the caller', async () => {
    const exporter = open();
    assert.equal(tracing.isOn, true);
    const result = await plan('get').invoke({}, () => {
      propagation.fromHeaders({ traceparent: `00-${CALLER_TRACE}-${CALLER_SPAN}-01` });
    });
    assert.equal(result.ok, true);
    const [span] = exporter.getFinishedSpans();
    assert.equal(span?.name, 'GET /orders/:orderId');
    assert.equal(span.kind, SpanKind.SERVER);
    assert.equal(span.spanContext().traceId, CALLER_TRACE);
    assert.equal(span.parentSpanContext?.spanId, CALLER_SPAN);
    testMatch.like(span.attributes, {
      'http.request.method': 'GET',
      'http.route': '/orders/:orderId',
      'ctx.kind': 'http',
    });
    assert.equal(span.attributes['user.id'], undefined);
    assert.equal(typeof span.resource.attributes['service.name'], 'string');
  });

  test('[app-t139] outgoing headers and log lines carry the trace of the call', async () => {
    const exporter = open();
    const lines = logger.$testCapture();
    await plan('get').invoke({});
    const [span] = exporter.getFinishedSpans();
    const ids = span?.spanContext();
    assert.equal(outgoing[0]?.['traceparent'], `00-${ids?.traceId ?? ''}-${ids?.spanId ?? ''}-01`);
    const line = lines.find((l) => l.message === 'reading the order');
    testMatch.like(line?.context, { traceId: ids?.traceId, spanId: ids?.spanId });
  });

  test('[app-t140] a refused call (4xx) is no error of the span; a failure (5xx) is', async () => {
    const exporter = open();
    await plan('locked').invoke({});
    await plan('broken').invoke({});
    const [locked, broken] = exporter.getFinishedSpans();
    assert.equal(locked?.status.code, SpanStatusCode.UNSET);
    assert.equal(locked.events[0]?.name, 'exception');
    testMatch.same(broken?.status, { code: SpanStatusCode.ERROR, message: 'Database is gone' });
    assert.equal(broken?.attributes['error.type'], 'leyyo.core.BaseError');
  });

  test('[app-t174] the exception and the status of a span carry the masked message only', async () => {
    const exporter = open();
    await plan('leaky').invoke({});
    const [span] = exporter.getFinishedSpans();
    const written = JSON.stringify({ status: span?.status, events: span?.events });
    assert.equal(span?.status.code, SpanStatusCode.ERROR);
    assert.equal(span.events[0]?.name, 'exception');
    for (const value of ['Ada Corvelli', 'cvc-77431']) {
      assert.equal(written.includes(value), false, written);
    }
    assert.ok(span.status.message?.startsWith('Card of ') === true, written);
  });

  test('[app-t141] spans of work below the call are its children', async () => {
    const exporter = open();
    await asl.$test({}, async () => {
      const outer = tracing.start('operation');
      await outer?.within(async () => {
        tracing.end(tracing.start('resolver'));
        return Promise.resolve();
      });
      tracing.end(outer);
    });
    const [inner, outer] = exporter.getFinishedSpans();
    assert.equal(inner?.name, 'resolver');
    assert.equal(inner.parentSpanContext?.spanId, outer?.spanContext().spanId);
  });
  test('[app-t207] work run later through asl.capture keeps the span active when it was captured, until the stop', async () => {
    open();
    const tracer = trace.getTracer('otel-test');
    const span = tracer.startSpan('call');
    const later = context.with(trace.setSpan(context.active(), span), () =>
      asl.$test({}, () => asl.capture()),
    );
    assert.equal(
      later(() => trace.getActiveSpan()),
      span,
    );
    span.end();
    await host?.stop();
    host = undefined;
    const plain = context.with(trace.setSpan(ROOT_CONTEXT, span), () =>
      asl.$test({}, () => asl.capture()),
    );
    assert.equal(
      plain(() => trace.getActiveSpan()),
      undefined,
    );
  });

  test('[app-t204] the caller of a message wins over a span of another trace; one of its own trace stays the parent', async () => {
    const exporter = open();
    const tracer = trace.getTracer('otel-test');
    const fromCaller = (): void => {
      propagation.fromHeaders({ traceparent: `00-${CALLER_TRACE}-${CALLER_SPAN}-01` });
    };
    // The span around a poll loop belongs to a trace of its own.
    const loop = tracer.startSpan('poll loop');
    await context.with(trace.setSpan(context.active(), loop), () =>
      plan('get').invoke({}, fromCaller),
    );
    loop.end();
    // The server span of the HTTP instrumentation continues the caller's trace.
    const callerContext = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: CALLER_TRACE,
      spanId: CALLER_SPAN,
      traceFlags: 1,
      isRemote: true,
    });
    const server = tracer.startSpan('GET', { kind: SpanKind.SERVER }, callerContext);
    await context.with(trace.setSpan(context.active(), server), () =>
      plan('get').invoke({}, fromCaller),
    );
    server.end();
    const [joined, , below] = exporter.getFinishedSpans();
    assert.equal(joined?.spanContext().traceId, CALLER_TRACE);
    assert.equal(joined.parentSpanContext?.spanId, CALLER_SPAN);
    assert.equal(joined.kind, SpanKind.SERVER);
    assert.equal(below?.spanContext().traceId, CALLER_TRACE);
    assert.equal(below.parentSpanContext?.spanId, server.spanContext().spanId);
    assert.equal(below.kind, SpanKind.INTERNAL);
  });
});

describe('lifecycle', () => {
  test('[app-t266] the ids of the trace that headers carry are named without a context; no valid trace is undefined', () => {
    open();
    const ids = { traceId: CALLER_TRACE, spanId: CALLER_SPAN };
    // Outside any call and any span: a transport asks before the call has a context.
    assert.equal(asl.isActive, false);
    testMatch.same(tracing.idsOf({ traceparent: `00-${CALLER_TRACE}-${CALLER_SPAN}-01` }), ids);
    // Header names in any case, and a header given as a list.
    testMatch.same(tracing.idsOf({ Traceparent: [`00-${CALLER_TRACE}-${CALLER_SPAN}-00`] }), ids);
    assert.equal(tracing.idsOf({}), undefined);
    assert.equal(tracing.idsOf({ traceparent: 'not-a-trace' }), undefined);
    assert.equal(
      tracing.idsOf({ traceparent: `00-${'0'.repeat(32)}-${CALLER_SPAN}-01` }),
      undefined,
    );
    assert.equal(
      tracing.idsOf({ traceparent: `00-${CALLER_TRACE}-${'0'.repeat(16)}-01` }),
      undefined,
    );
    // Asking leaves no span active and none exported.
    assert.equal(trace.getActiveSpan(), undefined);
  });

  test('[app-t267] a propagator set before the start is the one the tracer reads and writes with, and the stop leaves it', async () => {
    // A format of its own, as a cloud's trace header is: `Edge-Trace: <trace id>/<span id>`.
    const edge: TextMapPropagator = {
      fields: () => ['edge-trace'],
      inject: (ctx, carrier, setter) => {
        const span = trace.getSpanContext(ctx);
        if (span !== undefined) {
          setter.set(carrier, 'edge-trace', `${span.traceId}/${span.spanId}`);
        }
      },
      extract: (ctx, carrier, getter) => {
        const value = getter.get(carrier, 'Edge-Trace');
        const [traceId, spanId] = (typeof value === 'string' ? value : '').split('/');
        return traceId === undefined || spanId === undefined
          ? ctx
          : trace.setSpanContext(ctx, {
              traceId,
              spanId,
              traceFlags: TraceFlags.SAMPLED,
              isRemote: true,
            });
      },
    };
    assert.equal(otelPropagation.setGlobalPropagator(edge), true);
    onTestFinished(() => {
      otelPropagation.disable();
    });
    const exporter = open();
    const header = `${CALLER_TRACE}/${CALLER_SPAN}`;
    testMatch.same(tracing.idsOf({ 'edge-trace': header }), {
      traceId: CALLER_TRACE,
      spanId: CALLER_SPAN,
    });
    // The W3C header is not this propagator's, and a broken value names no trace.
    assert.equal(tracing.idsOf({ traceparent: `00-${CALLER_TRACE}-${CALLER_SPAN}-01` }), undefined);
    assert.equal(tracing.idsOf({ 'edge-trace': 'broken' }), undefined);
    assert.equal(tracing.idsOf({ 'edge-trace': 'x/y' }), undefined);
    // The call joins the caller's trace through the same format, and writes it on.
    await plan('get').invoke({}, () => {
      propagation.fromHeaders({ 'edge-trace': header });
    });
    const [span] = exporter.getFinishedSpans();
    assert.equal(span?.spanContext().traceId, CALLER_TRACE);
    assert.equal(span.parentSpanContext?.spanId, CALLER_SPAN);
    assert.equal(outgoing[0]?.['edge-trace'], `${CALLER_TRACE}/${span.spanContext().spanId}`);
    assert.equal(outgoing[0]['traceparent'], undefined);
    await host?.stop();
    assert.deepEqual(otelPropagation.fields(), ['edge-trace']);
  });

  test('[app-t142] OTEL_SDK_DISABLED keeps the traces off', async () => {
    load({ OTEL_SDK_DISABLED: 'true' });
    const lifecycle = testTool.lifecycle([OtelHost]);
    await lifecycle.start();
    try {
      assert.equal(tracing.isOn, false);
    } finally {
      await lifecycle.stop();
    }
  });

  test('[app-t143] the lifecycle starts the OTLP exporter and stops it', async () => {
    load({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9/' });
    const lifecycle = testTool.lifecycle([OtelHost]);
    await lifecycle.start();
    assert.equal(tracing.isOn, true);
    await lifecycle.stop();
  });
  test('[app-t144] a broken header value is a ConfigValueError naming the key, never the value', () => {
    load({ OTEL_EXPORTER_OTLP_HEADERS: 'api-key=vendor-secret%ZZ' });
    const error = testTool.errorOf(() => {
      new OtelHost().start();
    });
    assert.ok(error instanceof ConfigValueError);
    testMatch.like(error.params, {
      key: 'OTEL_EXPORTER_OTLP_HEADERS',
      header: 'api-key',
    });
    assert.ok(!JSON.stringify(error.params).includes('vendor-secret'));
    assert.ok(!error.message.includes('vendor-secret'));
    assert.equal(tracing.isOn, false);
  });

  test('[app-t165] a collector that cannot be reached fails neither the start nor the stop; it is warned about once, a bug still fails', async () => {
    load({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://user:secret@127.0.0.1:9/',
      OTEL_EXPORTER_OTLP_TIMEOUT: '3000',
    });
    const lines = logger.$testCapture();
    onTestFinished(() => {
      logger.$testReset();
    });
    const lifecycle = testTool.lifecycle([OtelHost]);
    await lifecycle.start();
    assert.equal(tracing.isOn, true);
    trace.getTracer('otel-test').startSpan('left for the last flush').end();
    const reports = await lifecycle.stop();
    assert.deepEqual(
      reports.filter((r) => r.error !== undefined).map((r) => r.error?.message),
      [],
    );
    const warned = lines.filter((l) => l.logger === 'leyyo.otel.OtelHost' && l.level === 'warn');
    assert.equal(warned.length, 1);
    testMatch.like(warned[0]?.fields, { endpoint: 'http://127.0.0.1:9/v1/traces' });
    assert.ok(JSON.stringify(warned[0]?.error).includes('ECONNREFUSED'));
    assert.ok(!JSON.stringify(warned).includes('secret'));

    // A bug of the exporter (a programming error, not the collector) still fails the stop.
    load();
    host = new OtelHost();
    host.open({
      export(): void {
        throw new TypeError('spans is not iterable');
      },
      shutdown: () => Promise.resolve(),
    });
    trace.getTracer('otel-test').startSpan('meets the bug').end();
    const stopping = host;
    host = undefined;
    const error = await testTool.rejectionOf(stopping.stop());
    assert.ok(error instanceof TypeError);
    assert.equal(lines.filter((l) => l.level === 'warn').length, 1);
  });

  test('[app-t166] a collector that never answers holds the stop no longer than its time limit, a positive number', async () => {
    const sockets: Socket[] = [];
    const hole = createServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => {
      hole.listen(0, '127.0.0.1', resolve);
    });
    onTestFinished(async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise((resolve) => hole.close(resolve));
      logger.$testReset();
    });
    const address = hole.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    load({
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(port)}`,
      OTEL_EXPORTER_OTLP_TIMEOUT: '300',
    });
    const lines = logger.$testCapture();
    const lifecycle = testTool.lifecycle([OtelHost]);
    await lifecycle.start();
    trace.getTracer('otel-test').startSpan('into the hole').end();
    const startedAt = Date.now();
    const reports = await lifecycle.stop();
    const tookMs = Date.now() - startedAt;
    assert.ok(tookMs < 2_000, `the stop took ${String(tookMs)} ms`);
    assert.equal(reports.filter((r) => r.error !== undefined).length, 0);
    const warned = lines.filter((l) => l.logger === 'leyyo.otel.OtelHost' && l.level === 'warn');
    assert.equal(warned.length, 1);
    testMatch.like(warned[0]?.fields, {
      endpoint: `http://127.0.0.1:${String(port)}/v1/traces`,
    });

    // The limit is a positive number of milliseconds; another value stops the start.
    load({ OTEL_EXPORTER_OTLP_TIMEOUT: '0' });
    const error = testTool.errorOf(() => {
      new OtelHost().start();
    });
    assert.ok(error instanceof ConfigValueError);
    testMatch.like(error.params, { key: 'OTEL_EXPORTER_OTLP_TIMEOUT' });
  });
});

describe('transport policy (common-1660)', () => {
  test('[app-t180] a plain http:// endpoint off loopback is refused at start in production; the vendor key never goes plain', () => {
    load({
      DEPLOY_ENV: 'production',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otlp.vendor.example:4318',
      OTEL_EXPORTER_OTLP_HEADERS: 'api-key=vendor-secret',
    });
    assert.equal(
      testTool.codeOf(() => {
        new OtelHost().start();
      }),
      'leyyo.core.transport.refused',
    );
    assert.equal(tracing.isOn, false);
  });

  test('[app-t181] OTEL_INSECURE_REASON lets a plain endpoint through and lists it', () => {
    load({
      DEPLOY_ENV: 'production',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.observability.svc:4318',
      OTEL_INSECURE_REASON: 'mTLS by the Istio sidecar',
    });
    host = new OtelHost();
    host.start();
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'otlp',
        name: 'traces',
        tls: 'none',
        hasCredentials: false,
        reason: 'mTLS by the Istio sidecar',
      },
    ]);
  });

  test('[app-t182] the default endpoint on this machine goes without an exception', () => {
    load({ DEPLOY_ENV: 'production' });
    host = new OtelHost();
    host.start();
    assert.equal(tracing.isOn, true);
    testMatch.same(transportPolicy.exceptions(), []);
  });
});

describe('the instrumentations of the libraries', () => {
  test('[app-t187] a request that carries a traceparent already is left to the client that wrote it', () => {
    const has = (headers: unknown): boolean => otelInstrumentations.carriesTraceContext(headers);
    assert.equal(has({ Traceparent: '00-a-b-01' }), true);
    assert.equal(has('host: x\r\ntraceparent: 00-a-b-01\r\n'), true);
    assert.equal(has(['host', 'x', 'traceparent', '00-a-b-01']), true);
    assert.equal(has(['x-note', 'traceparent']), false);
    assert.equal(has({ host: 'x' }), false);
    assert.equal(has('host: x\r\nx-traceparent: 1\r\n'), false);
    assert.equal(has(undefined), false);
  });
});
