<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                                 ░██            ░██
                                                 ░██            ░██
 ░██████  ░████████ ░████████         ░███████░████████░███████ ░██
      ░██ ░██    ░██░██    ░██░██████░██    ░██  ░██  ░██    ░██░██
 ░███████ ░██    ░██░██    ░██       ░██    ░██  ░██  ░█████████░██
░██   ░██ ░███   ░██░███   ░██       ░██    ░██  ░██  ░██       ░██
 ░█████░██░██░█████ ░██░█████         ░███████    ░████░███████ ░██
          ░██       ░██
          ░██       ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 opentelemetry
🟩 otel
🟩 tracing
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/app-otel

OpenTelemetry traces of a Leyyo service: a span per handler call (HTTP, GraphQL, gRPC, WebSocket,
events, cron...), the W3C trace context across services, the instrumentations of the libraries
below (HTTP clients, databases, caches, brokers) and the OTLP exporter to a Collector. Metrics
stay with `@leyyo/app-infra`: the Collector scrapes its Prometheus endpoint.

```bash
npm install @leyyo/app-otel @leyyo/core
```

## Setup

Start the process with the register entry, so the libraries are instrumented before the
application loads them (ES modules need its loader hook), and import the package once in the
entry point:

```bash
node --import @leyyo/app-otel/register dist/main.js
```

```ts
import '@leyyo/app-otel';
```

`OtelHost` joins the application like any injectable: when the lifecycle starts it makes the
tracer provider of OpenTelemetry the global one and plugs its tracer into `tracing` of
`@leyyo/core`; when it stops, the spans left are sent. Without the register entry the call spans
and the trace context still work; only the libraries loaded before the start are not instrumented.

The start never connects to the Collector: one that cannot be reached fails no start, and the
spans wait for the first export (app-t165). At the stop, a Collector that is missing, refuses the connection
or does not answer within `OTEL_EXPORTER_OTLP_TIMEOUT` (and within nine tenths of the shutdown
hook's own time limit) costs only the spans still buffered: `leyyo.otel.OtelHost` logs one `warn`
with the `endpoint` (without credentials or query) and the cause, or `timeoutMs` when it did not
answer, and the stop succeeds, so `application stopped` reports no failure and the exit code
stays 0. A programming error of the exporter or the processor (a `TypeError`, a `DeveloperError`)
still fails the stop.

## What is traced

- **Every call.** `compileHandler` of `@leyyo/core` gives each handler call a span named after its
  handler, or `GET /orders/:orderId` for an HTTP route. Its attributes are the call attributes of
  the core (`callAttributes`): the call fields whose rule names an OpenTelemetry `attribute`
  (`http.route`, `messaging.destination.name`, `code.function.name`, `error.type`...), never
  personal data, with `ctx.kind` and `ctx.correlationId` (app-t138). The log lines carry the same names, so a
  value has one name in logs and traces. The span of an HTTP server instrumentation above it gets
  the route and the name too.
- **Errors.** A failed call records its error; only a failure (5xx) marks the span as an error, a
  refused call (4xx) does not. The exception and the status carry the message as a log line writes
  it (`logger.mask` of the core): a message filled from a `@Pii` or `@Secret` param is sent with
  the masked param, credentials in it are replaced, so the tracing backend never sees more than
  the logs (app-t174).
- **Across services.** `propagation` of the core writes the `traceparent` of the active span into
  outgoing HTTP calls, gRPC calls and produced messages, and reads the caller's, so a call continues
  the caller's trace. The context fields keep travelling in `baggage`.
  The format is the global propagator's of OpenTelemetry, which the library instrumentations use
  too: the W3C trace context, unless the application set its own before the start
  (`propagation.setGlobalPropagator(...)` of `@opentelemetry/api`: B3, a cloud's header, a
  composite); the stop then leaves that propagator in place (app-t267).
- **The ids of incoming headers.** `tracing.idsOf(headers)` of the core answers the `traceId` and
  the `spanId` that headers carry, read with the same propagator, without a context and without
  starting a span: a transport can ask before the call has one (a function platform that
  correlates a call by its trace id). Headers with no trace, a broken value or an all-zero id
  answer `undefined` (app-t266). It needs `@leyyo/core` 2.0.266 or later.
- **Libraries.** The instrumentations of `@opentelemetry/auto-instrumentations-node` (`http`,
  `undici`, `pg`, `mysql2`, `mongodb`, `ioredis`, `kafkajs`, `amqplib`, `@grpc/grpc-js`, the AWS
  SDK...), except `fs`, `dns` and `net`. Their spans are children of the call's span.
- **Logs.** Every line written in a span carries `traceId` and `spanId` in its context.

## Settings

`OtelConfig` reads the keys of the OpenTelemetry specification, so the Collector, the Kubernetes
operator and the service agree:

| Key                                  | Default                 | Meaning                                                                                                                                                                        |
| ------------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OTEL_SDK_DISABLED`                  | `false`                 | no span is made or sent                                                                                                                                                        |
| `OTEL_EXPORTER_OTLP_ENDPOINT`        | `http://localhost:4318` | the Collector (OTLP over HTTP); traces go to `/v1/traces`                                                                                                                      |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` |                         | the full URL of the traces, over the endpoint                                                                                                                                  |
| `OTEL_EXPORTER_OTLP_HEADERS`         |                         | `key=value,...` sent with every export, values percent-encoded; a secret; a broken value stops the start with `ConfigValueError` (the key, never the value)                    |
| `OTEL_EXPORTER_OTLP_TIMEOUT`         | `10000`                 | milliseconds an export may take, its retries included; it bounds the last flush at the stop too; a value that is not a positive number stops the start with `ConfigValueError` |
| `OTEL_EXPORTER_OTLP_TRACES_TIMEOUT`  |                         | the time limit of the traces, over `OTEL_EXPORTER_OTLP_TIMEOUT`                                                                                                                |
| `OTEL_TRACES_SAMPLER`                | `parentbased_always_on` | `always_on`, `always_off`, `traceidratio`, `parentbased_*`                                                                                                                     |
| `OTEL_TRACES_SAMPLER_ARG`            | `1`                     | the ratio of the `traceidratio` samplers                                                                                                                                       |
| `OTEL_INSECURE_REASON`               |                         | a Leyyo key: the exception from the transport policy of `@leyyo/core` for a plain `http://` endpoint off loopback, with its reason                                             |

Since 2026-12-02 (common-1660) a plain `http://` endpoint off loopback is refused at start (`leyyo.core.transport.refused`): the headers (a vendor's API key) and the spans would cross the network in plain text. The default `http://localhost:4318` (a Collector or agent on this machine) needs nothing; a remote Collector goes over `https://`, or the deployment states why plain text is safe: `OTEL_INSECURE_REASON` for this exporter, or `TRANSPORT_TRUSTED_HOSTS` with `TRANSPORT_TRUSTED_REASON` for a network behind a mesh doing mTLS (`http://collector.observability.svc:4318`). The reason is required in `staging` and `production`; the exception is warned about once and listed in the health output (`transport-exceptions`).

The resource is `service.name` and `service.version` of `systemInfo`, `deployment.environment.name`
of `CommonConfig` (`deployEnv`), `host.name` and `service.instance.id`.

## Metrics over OTLP

The Prometheus endpoint of `@leyyo/app-infra` stays; `OTEL_METRICS_EXPORTER=otlp` sends the same
metrics to the Collector too. Every `OTEL_METRIC_EXPORT_INTERVAL` `otelMetrics` reads the registry
(`metricFactory.collect()` of `@leyyo/core`) and exports it as cumulative sums (counters), gauges
and histograms (their buckets), so no metric is defined twice and both sides show the same values.
The `service` and `env` labels are the resource on OTLP, not attributes of each point; summaries
are left out. A collector that cannot be reached is warned about once until an export works
again, and the stop sends the metrics one last time within the same limit as the spans.

| Key                                   | Default | Meaning                                                                        |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------ |
| `OTEL_METRICS_EXPORTER`               | `none`  | `otlp` sends the metrics to the Collector (`none` by default, unlike the spec) |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` |         | the full URL of the metrics, over `{endpoint}/v1/metrics`                      |
| `OTEL_EXPORTER_OTLP_METRICS_TIMEOUT`  |         | the time limit of the metrics, over `OTEL_EXPORTER_OTLP_TIMEOUT`               |
| `OTEL_METRIC_EXPORT_INTERVAL`         | `60000` | milliseconds between two exports                                               |

The headers, `OTEL_INSECURE_REASON` and the transport policy apply as for the traces. Without
`@leyyo/app-infra` (no metrics package) nothing is exported.

## Other backends

Datadog, New Relic, Axiom and Honeycomb need no package of their own: each takes OTLP, from a
Collector or directly at its OTLP endpoint, so `OTEL_EXPORTER_OTLP_ENDPOINT` and the vendor's key in
`OTEL_EXPORTER_OTLP_HEADERS` (`DD-API-KEY=...`, `api-key=...`, `Authorization=Bearer%20...`,
`x-honeycomb-team=...`) are all a service sets. Sentry is not a tracing backend here: the errors go
to it through `@leyyo/error`, with the Sentry target of `@leyyo/error-sentry`.

## Tests

`new OtelHost().open(new InMemorySpanExporter(), { isImmediate: true })` starts the traces with an
exporter of the test; `await host.stop()` and `testResets.$testRun()` of `@leyyo/core` end them.
