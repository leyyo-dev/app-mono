import { afterEach, describe, expect, it } from 'vitest';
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
  Lifecycle,
  logger,
  propagation,
  Registry,
  testResets,
  tracing,
  type ConfigSource,
} from '@leyyo/core';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { OtelConfig, OtelHost } from '@leyyo/app-otel';

const hostDef = defineHost({ fqn: 'otel-test.Controller', context: 'http' });
const Controller = hostDef.factory(() => hostDef.decorate());
const routeDef = defineEndpoint<string>({ fqn: 'otel-test.Route', context: 'http' });
const Route = routeDef.factory((path: string) => routeDef.decorate(path));

const call = defineAslRules<{ method: string; route: string; userId: string }>('otel-test.Call', {
  method: { type: 'text', attribute: 'http.request.method' },
  route: { type: 'text', attribute: 'http.route' },
  // Personal data is never a span attribute; @leyyo/core refuses pii with attribute.
  userId: { type: 'text', pii: true },
});

const outgoing: Record<string, string>[] = [];

@Controller()
class OrderController {
  @Route('/orders/:orderId')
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
  const source: ConfigSource = {
    name: 'test',
    keys: () => Object.keys(values),
    get: (key) => values[key],
  };
  config.load({ sources: [source] });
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

describe('[1.1] OtelConfig', () => {
  it('[1.1.1] reads the keys of the OpenTelemetry specification, with defaults', () => {
    load({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318',
      OTEL_TRACES_SAMPLER: 'parentbased_traceidratio',
      OTEL_TRACES_SAMPLER_ARG: '0.25',
    });
    expect(config.get(OtelConfig)).toMatchObject({
      sdkDisabled: false,
      exporterOtlpEndpoint: 'http://collector:4318',
      exporterOtlpTracesEndpoint: undefined,
      tracesSampler: 'parentbased_traceidratio',
      tracesSamplerArg: 0.25,
    });
  });

  it('[1.1.2] an unknown sampler is refused', () => {
    expect(() => {
      load({ OTEL_TRACES_SAMPLER: 'sometimes' });
      config.get(OtelConfig);
    }).toThrow();
  });
});

describe('[1.2] spans of the calls', () => {
  it('[1.2.1] a call is a server span named after its method and route, child of the caller', async () => {
    const exporter = open();
    expect(tracing.isOn).toBe(true);
    const result = await plan('get').invoke({}, () => {
      propagation.fromHeaders({ traceparent: `00-${CALLER_TRACE}-${CALLER_SPAN}-01` });
    });
    expect(result.ok).toBe(true);
    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('GET /orders/:orderId');
    expect(span?.kind).toBe(SpanKind.SERVER);
    expect(span?.spanContext().traceId).toBe(CALLER_TRACE);
    expect(span?.parentSpanContext?.spanId).toBe(CALLER_SPAN);
    expect(span?.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/orders/:orderId',
      'ctx.kind': 'http',
    });
    expect(span?.attributes['user.id']).toBeUndefined();
    expect(span?.resource.attributes['service.name']).toBeTypeOf('string');
  });

  it('[1.2.2] outgoing headers and log lines carry the trace of the call', async () => {
    const exporter = open();
    const lines = logger.$testCapture();
    await plan('get').invoke({});
    const [span] = exporter.getFinishedSpans();
    const ids = span?.spanContext();
    expect(outgoing[0]?.['traceparent']).toBe(`00-${ids?.traceId ?? ''}-${ids?.spanId ?? ''}-01`);
    const line = lines.find((l) => l.message === 'reading the order');
    expect(line?.context).toMatchObject({ traceId: ids?.traceId, spanId: ids?.spanId });
  });

  it('[1.2.3] a refused call (4xx) is no error of the span; a failure (5xx) is', async () => {
    const exporter = open();
    await plan('locked').invoke({});
    await plan('broken').invoke({});
    const [locked, broken] = exporter.getFinishedSpans();
    expect(locked?.status.code).toBe(SpanStatusCode.UNSET);
    expect(locked?.events[0]?.name).toBe('exception');
    expect(broken?.status).toEqual({ code: SpanStatusCode.ERROR, message: 'Database is gone' });
    expect(broken?.attributes['error.type']).toBe('BaseError');
  });

  it('[1.2.4] spans of work below the call are its children', async () => {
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
    expect(inner?.name).toBe('resolver');
    expect(inner?.parentSpanContext?.spanId).toBe(outer?.spanContext().spanId);
  });
});

describe('[1.3] lifecycle', () => {
  it('[1.3.1] OTEL_SDK_DISABLED keeps the traces off', async () => {
    load({ OTEL_SDK_DISABLED: 'true' });
    const lifecycle = new Lifecycle({
      container: new Container({ classes: [OtelHost] }),
      registry: new Registry(),
    });
    await lifecycle.start();
    try {
      expect(tracing.isOn).toBe(false);
    } finally {
      await lifecycle.stop();
    }
  });

  it('[1.3.2] the lifecycle starts the OTLP exporter and stops it', async () => {
    load({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9/' });
    const lifecycle = new Lifecycle({
      container: new Container({ classes: [OtelHost] }),
      registry: new Registry(),
    });
    await lifecycle.start();
    expect(tracing.isOn).toBe(true);
    await lifecycle.stop();
  });
  it('[1.3.3] a broken header value is a ConfigValueError naming the key, never the value', () => {
    load({ OTEL_EXPORTER_OTLP_HEADERS: 'api-key=vendor-secret%ZZ' });
    let error: unknown;
    try {
      new OtelHost().start();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigValueError);
    expect((error as ConfigValueError).params).toMatchObject({
      key: 'OTEL_EXPORTER_OTLP_HEADERS',
      header: 'api-key',
    });
    expect(JSON.stringify((error as ConfigValueError).params)).not.toContain('vendor-secret');
    expect((error as ConfigValueError).message).not.toContain('vendor-secret');
    expect(tracing.isOn).toBe(false);
  });
});
