import { afterEach, describe, test } from 'vitest';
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
  logger,
  Output,
  propagation,
  testResets,
  tracing,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { OtelConfig, OtelHost } from '@leyyo/app-otel';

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
});

describe('lifecycle', () => {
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
});
