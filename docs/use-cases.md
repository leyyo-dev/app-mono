# Use cases

The reasons behind the features of the application packages (infra, otel, bulk, events, config,
config-client, hub, web), written down so the examples, the tutorials and the getting-started guide
(Phase 6 of `todo.md` in leyyo/common-mono) can tell the story behind each API. One section per
feature: the situation, what a NestJS team does today, what Leyyo offers, what it brings, and why
it is shaped this way.

## A drain that fails readiness first (`@leyyo/app-infra`)

**Situation.** Kubernetes sends `SIGTERM` to a pod and, at about the same time, takes it out of
the Service. The two race: for a few seconds the load balancer still sends requests to a pod that
has already closed its HTTP server, and every rolling deploy ends in a handful of 502s. A pod that
hangs while closing is killed by `SIGKILL` later, with runs and locks left behind.

**In NestJS.** `app.enableShutdownHooks()` runs `onModuleDestroy`, `beforeApplicationShutdown` and
`onApplicationShutdown` on a signal. `@nestjs/terminus` adds `gracefulShutdownTimeoutMs`, a delay
before the application closes. Making the readiness probe answer 503 during that delay, and
bounding the whole stop so a hung hook cannot keep the pod alive, is code each team writes itself.

**What Leyyo offers.** Importing `@leyyo/app-infra` is enough: `InfraHost` owns `SIGTERM` and
`SIGINT`. The readiness probe fails at once, the load balancer gets `INFRA_DRAIN_DELAY_MS` to
notice it, then the lifecycle drains (`@OnDrain`, `@OnShutdown`) and the process exits, with 1
when a hook failed or the stop took longer than `INFRA_FORCE_EXIT_AFTER_MS`.

```bash
INFRA_DRAIN_DELAY_MS=5000        # readiness is DOWN, requests still served; 0 on a developer machine
INFRA_FORCE_EXIT_AFTER_MS=10000  # the drain after it; exit 1 when it takes longer
```

**What it brings.**

- Rolling deploys without 502s, with no code in the service.
- A known upper bound for the stop (15 s by default), so `terminationGracePeriodSeconds` can be
  set from it.
- The startup, live and ready probes and `/infra/info` (`starting`, `ready`, `draining`) come from
  the same package and follow the same lifecycle.

**Why it is shaped this way.** The signals are owned in one place; a service never installs its
own handlers, so two handlers can never race each other or exit early.

**app-u20**

## Packages tell how long their drain takes: `shutdown.need`

**Situation.** A scheduler waits for its running jobs and their final writes; a queue worker waits
for the job in hand. If the force exit is shorter than that wait, the process exits with 1 in the
middle of the drain: runs stay `running`, locks stay held. Nobody notices until a deploy leaves a
job stuck.

**In NestJS.** Nothing. The shutdown time is a number in the Helm chart, unrelated to what the
modules inside the process need.

**What Leyyo offers.** A package tells its need once; when the application gets ready, every need
longer than `INFRA_FORCE_EXIT_AFTER_MS` is warned about once, with the value to set.

```ts
import { shutdown } from '@leyyo/app-infra';

shutdown.need('scheduler', 60_000); // the wait for running runs and their final writes
```

**What it brings.**

- The mismatch shows at start, in the log, with a `fix` that names the value of
  `INFRA_FORCE_EXIT_AFTER_MS` and of `terminationGracePeriodSeconds`; not after a broken deploy.
- `@leyyo/scheduler` already calls it, so a team using it gets the warning without knowing the
  scheduler's internals.

**app-u21**

## A readiness report per connection: `required`, `usedBy`, `DEGRADED`

**Situation.** A service talks to a database it cannot work without, a Redis it can live without,
and a search engine only one listener uses. When Redis goes down, should every pod leave the
Service? And when a probe fails, which part of the code needed that connection?

**In NestJS.** `@nestjs/terminus` has health indicators for TypeORM, Mongoose, Prisma, HTTP,
memory and disk, and a custom indicator is easy to write. A check is up or down; whether a down
dependency takes the pod out of the Service, and which providers use a connection, is up to the
team. The ORM modules usually make the whole start fail when their database is down.

**What Leyyo offers.** One `health.register` per dependency, critical or not. The data-source
packages register a non-critical check per connection on their own; the report shows whether the
connection is `required` (its setup did not say `.optional()`) and `usedBy`, what took it from the
pool (a repository, a listener, a job).

```ts
import { health } from '@leyyo/app-infra';

health.register({ name: 'redis', critical: false, timeoutMs: 500, check: () => redis.ping() });
```

A failing critical check makes the service `DOWN` (503), a non-critical one `DEGRADED`.
`INFRA_CRITICAL_REQUIRED=true` makes the checks of the required connections critical.

**What it brings.**

- A shared dependency that is down does not take every pod out at once (the default); a team that
  wants it opts in with one variable.
- The report says who needs a connection, so an incident starts with the right owner; it goes to
  the holder of the metrics credentials, while a probe gets only the status (see "Probes that do
  not tell what the service runs on").
- The error of a failing check is logged, never put into the report: a driver's message may name
  hosts, users or queries.

**Why it is shaped this way.** It goes with the optional connections of `@leyyo/core`: a service
starts without an optional connection, retries it in the background and fails fast while it is
down, so readiness and start-up tell the same story.

**app-u22**

## Metrics behind a token, and who the pod is: `/infra/metrics`, `/infra/info`

**Situation.** `/metrics` leaks route names, error counts and the versions of libraries; on most
services it is open to anyone who reaches the pod. When an incident starts, the first questions
are which version, which commit, which node and how long it has been up.

**In NestJS.** `@willsoto/nestjs-prometheus` serves prom-client's metrics on an open controller;
protecting it means extending the controller. An info endpoint is written by hand.

**What Leyyo offers.** The metrics are behind `metricsAccess`: the bearer token of
`INFRA_METRICS_TOKEN` by default, failing closed outside a developer machine or `development`. A
team may put another check in its place:

```ts
import { metricsAccess } from '@leyyo/app-infra';

metricsAccess.use(async ({ headers }) =>
  (await apiKeys.isValid(headers['api-key']))
    ? { isAllowed: true }
    : { isAllowed: false, challenge: 'ApiKey' },
);
```

`/infra/info` answers `ServiceInfo`: the name and version, the version of `@leyyo/core`, the
environment, the region, the commit, the build time, the pod, its node, namespace and address,
the uptime, the stage, the deferred work not settled yet (`backgroundWorkPending`: what a stop
would wait for, the work answers handed to `asl.defer`) and, on demand, the runtime dependencies
(`INFRA_INFO_DEPENDENCIES`: `none` by default, `declared` or `resolved`). A package adds a part of
its own with `serviceInfoReader.addPart(...)`.

**What it brings.**

- No open metrics endpoint in `test`, `staging` or `production` by accident.
- Every metric has the `service` and `env` labels, and the HTTP metrics of `@leyyo/server`
  (`http_server_requests_total`, `http_server_request_duration_seconds`) are attached on their
  own.
- The Prometheus client (`@prometheus-io/client`, the successor of the deprecated prom-client) is
  re-exported as `prometheus`, so services never install a second copy.
- Before a pod is drained, one request tells whether work deferred after its answers is still
  running; the gauge `background_work_pending` shows the same count on a dashboard.

**app-u23** app-t172

## Probes that do not tell what the service runs on (2026-11-24)

**Situation.** The probe routes answer without credentials, since Kubernetes calls them without
any. Anyone who reaches a pod (another workload in the cluster, a gateway rule written too wide)
reads from `/ready` which databases, caches and services the application uses and why it is
down, and from `/info` the exact versions of its libraries: enough to fingerprint the service and
pick the known vulnerabilities to try.

**In NestJS.** `@nestjs/terminus` answers the full report (`info`, `error`, `details`) on the
health route to every caller; hiding it means a second route or a guard written by hand.

**What Leyyo offers.** An anonymous `/infra/ready` answers only `{ status }`, with the same HTTP
status (200, or 503 when `DOWN`), which is all a probe reads. The full report (the checks with
their `details`, `required` and `usedBy`, and the `reason` of a `DOWN`) goes to a caller that
`metricsAccess` lets read the metrics, the bearer token of `INFRA_METRICS_TOKEN` by default.
`/infra/info` lists no dependency versions unless `INFRA_INFO_DEPENDENCIES` asks for them.

```bash
INFRA_PUBLIC_READY_DETAILS=true   # the full report of /infra/ready for every caller
INFRA_INFO_DEPENDENCIES=declared  # or resolved: the dependencies in /infra/info
```

**What it brings.**

- A probe route that is reached by mistake tells nothing but up or down.
- The details stay one header away for the people who run the service, with the credentials they
  use for the metrics already.
- A service that relied on the earlier defaults (the dependency ranges in `/infra/info`, the
  full report for every caller) turns them back on with the two variables above.

**Why it is shaped this way.** The probes must stay open for Kubernetes, so what they say is cut
down instead of closing them. The metrics credentials already mark who may see the inside of a
service, so the details follow them rather than a second secret.

**app-u149** app-t147, app-t148, app-t117

## Serving `/infra` on a port of its own (planned, todo [2])

**Situation.** The probes and the metrics live on the same port as the API. Whatever stands in
front of the service (an ingress, a gateway) must be told never to route `/infra`, and one wrong
rule exposes them.

**In NestJS.** A second `NestFactory.create` on another port, or a second HTTP server by hand.

**What Leyyo plans.** An option, like `management.server.port` of Spring Boot Actuator, to serve
the `/infra` routes on a port of their own: Kubernetes and Prometheus call that port, the Service
opens only the main one. One port stays the default. Whether it belongs here or to `@leyyo/server`
(a second listener of the HTTP server provider) is still open.

**app-u24**

## One span per call, with the same names in logs and traces (`@leyyo/app-otel`)

**Situation.** A trace shows the HTTP request and the database query, but not which handler ran,
and a message consumed from Kafka starts a new trace. The logs call the route `path` and the
trace `http.route`, so jumping from one to the other is guesswork.

**In NestJS.** The OpenTelemetry Node SDK with `@opentelemetry/instrumentation-nestjs-core`, or
`nestjs-otel`, gives spans for controllers and handlers and is in scope close to Leyyo. The names
of the log fields and the span attributes are aligned by the team, and a refused request (4xx) is
often marked as an error.

**What Leyyo offers.** `compileHandler` of the core gives every handler call a span, whatever its
transport (HTTP, GraphQL, gRPC, WebSocket, events, cron, ...). Its attributes are the call fields
whose rule names an OpenTelemetry attribute, and the log lines carry the same names. `traceparent`
goes into outgoing HTTP calls, gRPC calls and produced messages.

```bash
node --import @leyyo/app-otel/register dist/main.js
```

```ts
import '@leyyo/app-otel';
```

**What it brings.**

- One name per value in logs and traces; every log line in a span carries `traceId` and `spanId`.
- Only a failure (5xx) marks a span as an error; a refused call (4xx) does not raise alerts.
- The settings are the `OTEL_*` keys of the specification, so the Collector, the Kubernetes
  operator and the service agree; `OTEL_EXPORTER_OTLP_HEADERS` is a secret and a broken value
  fails the start naming the key, never the value.
- Tests: `new OtelHost().open(new InMemorySpanExporter(), { isImmediate: true })`.

**Why it is shaped this way.** Metrics stay with `@leyyo/app-infra`; the Collector scrapes its
Prometheus endpoint, so a service has one way to export each signal.

**app-u25**

## The trace id of a call before it has a context, in the format the platform sends (`@leyyo/app-otel`)

**Situation.** A function platform or a load balancer puts its trace into a header of its own
(`X-Cloud-Trace-Context`, B3) and the service wants that trace id as the correlation id of a call
that came without one. The transport needs it before the call has a context, so nothing is active
to ask, and a second parser of the header next to the tracer's drifts from it.

**In NestJS.** The global propagator of the OpenTelemetry SDK is set in the tracing bootstrap; a
middleware that needs the ids early calls `propagation.extract` itself or parses the header by
hand.

**What Leyyo offers.** `tracing.idsOf(headers)` of the core answers the trace id and the span id
that the headers carry, read by the tracer of `@leyyo/app-otel` with the global propagator of
OpenTelemetry: the same one that joins the call to its caller and writes the outgoing headers.
It needs no context and starts no span; headers without a valid trace answer `undefined`. The
propagator is the W3C one, unless the application set its own before the start:

```ts
import { propagation } from '@opentelemetry/api';
import { CompositePropagator, W3CTraceContextPropagator } from '@opentelemetry/core';
import { B3Propagator } from '@opentelemetry/propagator-b3';

// Before the application starts (the top of main.ts, or a module of --import).
propagation.setGlobalPropagator(
  new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new B3Propagator()] }),
);
```

```ts
const ids = tracing.idsOf(request.headers); // { traceId, spanId } | undefined
```

**What it brings.**

- One reader of the trace headers: the ids a transport asks for, the parent of the call's span
  and the headers of the library instrumentations never disagree about the format.
- A format the platform speaks is one line at the start, not a parser in every transport.
- A broken or all-zero header is no trace: `undefined`, never an error of the call.

**Why it is shaped this way.** The global propagator is where OpenTelemetry itself keeps this
choice and what its instrumentations read, so a second setting of Leyyo's could only contradict
it. The stop lets go of the propagator only when the package set it.

**app-u268** app-t266, app-t267

## Tracing on, no Collector: the pod still stops cleanly (`@leyyo/app-otel`)

**Situation.** Tracing is switched on in every environment, but the Collector is not always
there: a developer machine, a test cluster, a Collector being redeployed, a network policy that
drops the traffic. At the stop the last flush waits for an answer that never comes, the pod is
killed by `SIGKILL` at the end of its grace period, and the stop is reported as failed with exit
code 1, so a missing piece of observability looks like a broken service.

**In NestJS.** The OpenTelemetry Node SDK is shut down by hand in `onApplicationShutdown`
(`sdk.shutdown()`); bounding it, telling a missing Collector from a bug and deciding whether the
process exits with an error is code each team writes itself.

**What Leyyo offers.** The start never connects to the Collector. At the stop, the last flush is
bounded by `OTEL_EXPORTER_OTLP_TIMEOUT` (10 seconds by default, its retries included) and by the
shutdown hook's own time. A Collector that cannot be reached or does not answer costs only the
spans still buffered: one `warn` from `leyyo.otel.OtelHost` with the `endpoint` (no credentials)
and the cause or `timeoutMs`, and the stop succeeds with exit code 0. A programming error of the
exporter still fails the stop.

```bash
OTEL_EXPORTER_OTLP_TIMEOUT=3000         # each export and the last flush, in ms
OTEL_EXPORTER_OTLP_TRACES_TIMEOUT=2000  # the traces only, over the one above
```

**What it brings.**

- Tracing can stay on everywhere; a missing Collector never fails a start, a stop or a rolling
  deploy.
- A known upper bound for the last flush, inside the drain's own budget.
- One line that says where the spans should have gone, without the credentials of the endpoint.
- A time limit that is not a positive number fails the start naming the key (`ConfigValueError`).

**Why it is shaped this way.** Traces are best effort; losing the last buffered spans is cheaper
than a stop that hangs or an exit code that pages someone. A bug is not the Collector's absence,
so it still surfaces.

**app-u167** app-t165, app-t166

## Bulk requests through the real routes (`@leyyo/app-bulk`)

**Situation.** A screen needs an order, its customer and a list of lines: three calls, each with
its round trip through the gateway. Mobile clients on a slow network feel every one of them.

**In NestJS.** Nothing. A team writes a batch endpoint that calls services directly, skipping the
guards, pipes and interceptors of the routes, or a GraphQL layer only for this.

**What Leyyo offers.** One `POST /{basic-name}/bulk` with entries by key. Each entry goes through
`httpServer.dispatch` of `@leyyo/server`, with the same input pipeline, policies and errors as a
request of its own, without a network:

```json
{
  "order": { "method": "GET", "path": "/orders/7", "query": { "expand": ["lines"] } },
  "created": { "method": "POST", "path": "/orders", "body": { "title": "new" } }
}
```

The answer is always 200, with a result per key: its own `status`, `headers` and `body`.

**What it brings.**

- No second code path: authorization, validation and errors are those of the routes.
- An entry fails alone; every entry inherits the headers of the bulk request (authorization,
  correlation id, language) and may add its own.
- Safe by default: no nested bulk (`NestedBulkError`), no entry reaches Leyyo's own endpoints
  (probes, metrics, hooks, docs), at most `BULK_MAX_ENTRIES` (50) entries and `BULK_CONCURRENCY`
  (10) at a time.
- The shapes (`BulkRequestBody`, `BulkResponseBody`) are in `@leyyo/app-types`, shared with front
  ends.

**app-u26**

## Config changes while running, with rollback (`@leyyo/app-config`, 2026-11-11)

**Situation.** A pool is too small under load, a timeout too short. Changing an environment
variable means a new rollout of every pod, for one number. And when a team does change values at
runtime, a wrong value or a listener that throws leaves the service half changed.

**In NestJS.** `@nestjs/config` loads the values once, at start. Changing them while running is
code by hand, with no rule on which fields may change, no check of the whole section and no
rollback.

**What Leyyo offers.** A field changes while running only when someone listens to it; `@Sealed`
fields never change, `@Secret` ones only through a rotation. A change is checked for the whole
section, the listeners run, and a failing or slow listener puts the section back.

```ts
@Config('shop.Db', { prefix: 'DB', path: 'shop.db' })
class DbConfig {
  @Field('leyyo.core.PlainText')
  @ConfigKey()
  @Sealed()
  host = 'db.local';
  @Field('leyyo.core.Integer')
  @ConfigKey({ validate: (v) => Number(v) <= 100 })
  poolSize = 10;
}

@Injectable()
class Pool {
  @OnConfigChange(DbConfig, 'poolSize')
  resize(next: number, previous: number): void {
    // ...
  }
}

const results = await configChanges.apply(
  { 'shop.db': { poolSize: 20 } },
  { actor: 'ops', reason: 'load' },
);
```

**What it brings.**

- A value that does not fit refuses the whole change (`ConfigChangeRefusedError`); the old values
  stay.
- A failing listener, or one slower than `CONFIG_CHANGES_HANDLER_TIMEOUT_MS` (30 s), rolls the
  section back and tells the listeners that had run (`ConfigChangeRolledBackError`).
- `apply` never throws for the data: each section ends `applied`, `unchanged`, `refused` or
  `rolled-back`, logged with secrets masked.
- The mounted settings files are watched, and `configChanges.schema()` lists the sealed, secret
  and open fields, so a config server offers only what can change.

**Why it is shaped this way.** Moved out of the core on 2026-11-11: the core keeps only who
listens (`config.onChange`, `settings.onChange`, `@OnConfigChange`) and the markers; without this
package values stay as they were loaded, and a service that needs no runtime changes loads none
of this code.

**app-u27**

## A config server client that starts without its server (`@leyyo/app-config-client`, 2026-11-13)

**Situation.** Values per service and environment kept in one place, with history and rollback,
like Spring Cloud Config. But a config server that is down must not keep every service from
starting.

**In NestJS.** Nothing native; a custom loader in `ConfigModule.forRoot({ load: [...] })` that
calls the server at start, and the start fails when it does not answer.

**What Leyyo offers.** The client loads the values at the bootstrap stage with one HTTP call
through an HTTP client the application attached; they are a layer above the mounted settings
file.

```ts
import { configServer } from '@leyyo/app-config-client';
import { HttpClient } from '@leyyo/http';

new HttpClient({ name: 'config-server', baseUrl: config.get(AppConfig).configServerUrl }).attach();
configServer.use({ client: 'config-server', environment: 'prod' });
```

**What it brings.**

- When the server cannot be reached, the pod starts on the layers below (the mounted ConfigMap is
  the last copy the deploy wrote), logs `config server down` once and retries in the background
  as an optional connection; once it answers, its values are applied like a change while running.
- Changes while running come over the hub (`hubAreas.config(...)`), and every pod reports its
  outcome on `config.results`; the server shows them per pod.
- Secrets are never stored on the server; they change only by a rotation (`isRotation: true`).
- Tests use `ConfigServerMemory` of `@leyyo/app-config-client/testing`, with `isDown` to try the
  start without the server.

**Why it is shaped this way.** A change refused or rolled back on some pods is not rolled back on
the others; each pod tells its result, and a rollback is a new change, never an edit of history.

**app-u28**

## Secret fields from a secret store, rotated while running (`@leyyo/app-config`, 2026-12-18)

**Situation.** The database password lives in AWS Secrets Manager (or GCP Secret Manager, Azure
Key Vault, Vault, OpenBao) and is rotated there every 30 days. The service must take it at the
start and take the new one without a restart, and the password must never show in logs, in the
config schema the hub publishes or in errors.

**In NestJS.** Nothing native; a custom loader in `ConfigModule.forRoot({ load: [...] })` calls the
SDK once at start. A rotation needs a restart, or a timer and a cache written by hand.

**What Leyyo offers.** A store is a source next to the environment and the files; each cloud is
its own package, so the service installs only its SDK.

```ts
import { secretSources } from '@leyyo/app-config';
import { AwsSecretStore, SecretsManagerClient } from '@leyyo/app-config-aws';

secretSources.use({
  store: new AwsSecretStore({ client: new SecretsManagerClient({ region: 'eu-west-1' }) }),
  // An own section by its path; a driver of leyyo by its environment keys.
  secrets: {
    'shop.db': { password: 'prod/shop-db#password' },
    SQL_POSTGRES_USER: 'prod/orders-db#user',
    SQL_POSTGRES_PASSWORD: 'prod/orders-db#password',
  },
});
```

**What it brings.**

- Any setting of leyyo's own drivers comes from the store by its environment key, user and
  password from one secret, with nothing set in the environment (2026-12-31; app-t324 … app-t328).

- The secrets load at bootstrap above the environment, all or nothing; only `@Secret` fields take
  them.
- Every `CONFIG_SECRETS_REFRESH_MS` (5 minutes) the store is asked again; a new version is applied
  as a rotation, so `@OnConfigChange(DbConfig, 'password')` reconnects the pool, and a failing
  listener rolls it back. `secretSources.refresh()` takes a rotation event at once.
- The value is masked in the logs, absent from `configChanges.schema()` and from
  every error; the sources keep only versions.
- Tests use `SecretStoreMemory` of `@leyyo/app-config/testing` (`set` raises the version, `isDown`
  fails reads).
- When a secret cannot be read the cause says why: on Vault a secret that is not there or was
  deleted is `NotFoundError`, a refused token or a path outside its policy
  `HttpClientUpstreamError` (403), a server that is away `HttpClientNetworkError`; seen on a real
  Vault 2.2 (2026-12-23). A deleted secret keeps its last value in the running service.
- On the clouds the cause is the error of the SDK (2026-12-23, on fakes behind the real SDK
  clients; no account yet): `ResourceNotFoundException` or `AccessDeniedException` of AWS, the
  gRPC code of GCP (`NOT_FOUND`, `FAILED_PRECONDITION` for a disabled version,
  `PERMISSION_DENIED`), a `RestError` of Azure (404 `SecretNotFound`, 403 `Forbidden`). The README
  of each store has its table.
- A store that does not answer cannot hold the start: the three cloud stores end a read as a
  whole at `timeoutMs` (10 s by default, the SDK's tries included) and cancel the call, with
  `SecretTimeoutError` as the cause. Without it google-gax retried an unreachable service for
  60 s, and the AWS and Azure clients waited without end on an endpoint that took the connection
  and never answered (the user, 2026-12-23; app-t283 … app-t286).
- A `#field` that is a number or a boolean is taken as its text, so the `port` of an AWS RDS
  secret (`"port": 5432`) fills a field without rewriting the secret; an object, an array or
  `null` stays a `SecretFormatError` (the user, 2026-12-23; app-t282, app-t287 on a real Vault).

**Why it is shaped this way.** A config server never stores secrets; the store that rotates them
stays their only owner, and the service reads them from there.

**app-u254**

## The config server itself (planned, todo [4])

**Situation.** The client and its contract exist; the server that keeps the values per service
and environment, the history, the rollback and the results of each pod does not yet.

**What Leyyo plans.** The server is an application of impala-rd, built at the end with the other
impala-rd work, together with how a service and the server prove who they are. Until then the
client calls with the authorization of the HTTP client the application attached, and the changes
come signed over the hub.

**app-u29**

## Product analytics from the events a service already emits (`@leyyo/app-analytics`, 2026-12-18)

**Situation.** Product wants to know who places orders and who renews a subscription, in PostHog
(or Segment, Mixpanel, Amplitude). The service already emits these as local events. The events
must carry the user, and never an email, a name or a token.

**In NestJS.** The service calls the vendor's SDK at each place (`posthog.capture(...)`), takes the
user from the request by hand and picks the fields by hand; nothing stops an email from going out.

**What Leyyo offers.** The events are chosen by name; the rest is the package's.

```ts
analytics.use({
  sink: new PostHogSink({ client: 'posthog', apiKey }),
  events: [ORDER_PLACED, 'shop.subscriptions.*'],
});
```

**What it brings.**

- The user comes from the call (`sub` of `AUTH_CLAIMS`); an event without one is skipped.
- `@Pii` and `@Secret` fields, values seen as personal data in the call and the names of `omit`
  never leave, at any depth.
- Batches every `ANALYTICS_FLUSH_MS`, the rest at shutdown; a service that is down keeps the events
  up to `ANALYTICS_MAX_QUEUE`; a UUID per event, so a batch sent twice counts once.
- No SDK: each sink is one HTTP call through `@leyyo/http`, so the address (an EU region, a
  self-hosted PostHog) and the credentials are the application's.

**Why it is shaped this way.** Analytics reads what the code already says happened; it never adds
calls to the business code, and personal data is left out by the same marks that mask logs.

**app-u265**

## Pausing readers on every pod from the hub (2026-11-10)

**Situation.** A downstream database is being migrated, or a poison message keeps crashing a
consumer. The team wants to stop one consumer group, on every pod, now, without a deploy, and
start it again later. A pod that starts in the meantime must start paused.

**In NestJS.** `@nestjs/microservices` has no pause for a running consumer; kafkajs' `pause()` is
per process. Pausing every pod, and keeping the pause for pods that start later, is code by hand.

**What Leyyo offers.** `hubAreas.messaging()` makes every messaging base (broker, queue, pubsub,
mqtt) listen to `{area}.pause-reader` and `{area}.resume-reader` on every pod, for the areas
listed in `HUB_MESSAGING_COMMANDS`. A command names readers by the fields of their endpoints
(`service`, `pod`, `source`, `target`, `group`); a field left out matches every reader.

```ts
import { hubAreas } from '@leyyo/app-hub';

hubAreas.messaging(); // with HUB_MESSAGING_COMMANDS=broker;queue
```

**What it brings.**

- One command from the central application reaches every pod.
- A pause holds until a resume lifts it; a pod asks for the pauses that hold at start
  (`{area}.paused-readers`), and a reader that starts later starts paused.
- Off by default: an area not listed is not even listened to.

**app-u30**

## Log levels from the center, audited before applied (`hubAreas.logger`)

**Situation.** An incident in production needs `debug` on one logger of one service, now, and
back to `info` later. A redeploy changes the pods and maybe the bug.

**In NestJS.** The Nest logger has no runtime level per logger; with pino or winston a team writes
an admin endpoint per service, and it changes only the pod that answered.

**What Leyyo offers.** With `@leyyo/log-levels` installed, `hubAreas.logger(logLevels)` feeds the
levels the central application sets into the over-the-air layer, on every pod; a pod that starts
takes the levels that hold (`HUB_LOGGER_SHOULD_FETCH_ON_START`).

```ts
import { hubAreas } from '@leyyo/app-hub';
import { logLevels } from '@leyyo/log-levels';

logLevels.install();
hubAreas.logger(logLevels);
```

**What it brings.**

- A level set from the center stays until the next command, also across restarts. With an end
  (`{ level, expiresAt }`) every pod ends it itself at the same moment, also while the center is away:
  nobody has to remember to turn `debug` off.
- Every change is written before it applies, at `warn`, through `leyyo.audit.hub`, and no level
  set over the air reaches the loggers under `leyyo.audit`: a `*: silent` cannot hide itself.
- Off by default (`HUB_LOGGER_CAN_SET_LEVELS`); a deployment turns it on.

**app-u31**

## Watched errors, folded (`hubAreas.errors`, 2026-11-10)

**Situation.** Product wants a message when `PaymentDeclinedError` happens in any service; ops
wants a ticket when `company.invoice.*` errors appear. Writing it into each handler spreads the
concern everywhere, and during an outage it floods whatever receives it.

**In NestJS.** An exception filter per application that forwards errors to Sentry or a webhook;
which errors are forwarded is in code, and changing the list is a deploy.

**What Leyyo offers.** The central application names the errors it wants to hear of
(`errors.watch-changed`: `{ "on": ["company.invoice.*"], "off": ["leyyo.*"] }`); each watched error
goes up as `errors.raised` when it is created, once, in its public form (never its sensitive
values).

```ts
hubAreas.errors();
```

**What it brings.**

- The list changes at runtime, on every pod, without a deploy; while nothing is watched an error
  costs one check.
- A flood never floods the hub: the errors of one name are folded per `HUB_ERRORS_WINDOW_MS`
  (10 s) into one message with `count` and `firstAt`, and a pod sends at most
  `HUB_ERRORS_MAX_PER_SECOND` (20) messages a second.
- An error created while one is being told is never watched, so a failing transport cannot feed
  the watcher with itself.

**app-u32**

## Hub areas: opt-in, signed, audited (2026-11-15)

**Situation.** Anyone who can publish to the broker could send `logger.levels-changed` with
`{"levels":{"*":"silent"}}` and silence every service, or change config values. A remote control
channel is an attack surface.

**In NestJS.** There is no remote control channel, so there is nothing to protect; but the admin
endpoints a team writes for the same purpose rarely get signatures, replay protection or an audit
line.

**What Leyyo offers.** The areas that change what a service does are off by default
(`HUB_LOGGER_CAN_SET_LEVELS`, `HUB_ERRORS_CAN_WATCH`, `HUB_CONFIG_CAN_CHANGE`); registering one in
code only makes it possible, the deployment turns it on. Every downstream message is checked with
`HUB_SIGNING_KEY` (HMAC-SHA256, a 5 minute window, replays refused, a previous key for rotation)
before an area sees it; each area may have its own key (`HUB_CONFIG_SIGNING_KEY`, ...). What the
areas send up is signed with `HUB_REPORT_KEY`.

**What it brings.**

- A config server that holds only the config key cannot silence the logs.
- Every change is audited before it applies; the config line names sections and keys, never
  values.
- A version applied already is refused, beyond the signature's window.

**Why it is shaped this way.** The signature check lives in the hub of `@leyyo/core` (section 6.12
of `docs/hooks.md` in leyyo/common-mono); until the core with it is published, this repository runs
on the published core, where the opt-in and the audit lines work but the signature is not checked.

**app-u33**

## Which services run, where and in which version (`hubAreas.service()`)

**Situation.** Forty services run in three environments. Somebody asks which version of billing runs
in the European production, and whether every pod has it. The answer is spread over the cluster,
the pipelines and a wiki page.

**In NestJS.** Nothing in the framework tells it; teams ask Kubernetes, or each writes a heartbeat
to a table or a registry of its own.

**What Leyyo offers.** One line, `hubAreas.service()`, and three settings
(`HUB_SERVICE_APPLICATION`, `HUB_SERVICE_COMPONENT`, `HUB_SERVICE_ENVIRONMENT`). Every process says who
it is on `service.declared`, with its version and start time, at start and again within five
minutes.

**What it brings.**

- A central registry fills itself, also for services outside the cluster.
- A stopped instance is known by its silence; a crash needs no goodbye message.
- The message is signed with `HUB_REPORT_KEY`, so nobody else announces a service.

**Why it is shaped this way.** The codes are set, never split out of the service's name: a wrong guess
would file a service under another application. The environment is a free code because
`DEPLOY_ENV` has four values and cannot tell `prod-eu` from `prod-us`. A missing code or a hub that is
down never stops the service.

**app-u312** app-t307, app-t308, app-t309, app-t310, app-t311

## A wrong value in the config server does not stop the pods that start

**Situation.** Somebody saves `many` for a page size in the config server at night. The running pods
refuse it. In the morning a deploy, or a node that is drained, starts new pods, and none of them
comes up.

**In NestJS.** The config is read once at the start (`ConfigModule`, a `load` function per source) and
validated as a whole: a wrong value of a remote source ends the start, unless the team writes the
fallback itself.

**What Leyyo offers.** The section with the wrong value keeps the layers below (the environment, the
files, the defaults in code), the pod starts, and the server hears which section was refused on
`config.results`. The declared schema carries the type and the limits of every field, so a server
can refuse `many` before it is saved.

**What it brings.**

- One mistake in the center cannot stop a deploy, as a config server that is down cannot.
- The mistake is seen: a `warn` line on the pod and a refused result in the center.
- The other sections take their values.

**Why it is shaped this way.** The layers below were checked before the server was asked, so there is
always a valid state to go back to. A secret store has none, so a wrong or missing secret still stops
the start.

**app-u319** app-t313, app-t314, app-t315, app-t317

## A change for the test environment never reaches production

**Situation.** The test and the production deployments of a service share one broker. An operator
lowers a timeout for test, and the message reaches every pod of the service.

**In NestJS.** There is no central channel for config, levels or watched errors; a team that builds one
decides itself how a message is addressed.

**What Leyyo offers.** A message of the hub may name an `environment`; a pod takes only those of its
`HUB_SERVICE_ENVIRONMENT`. It holds for the config, the log levels, the watched errors and the error
report rules.

**What it brings.** One broker serves several environments, and the center says for which one a change
is.

**Why it is shaped this way.** A pod that does not know its environment skips such a change with a
warning: applying it would be a guess, and the wrong guess lands in production. A message without
an environment works as before.

**app-u320** app-t316

## A host root that answers its files (`@leyyo/app-web`)

**Situation.** A service that is the root of its own host (`https://orders.example.com`) is asked
for files it never wrote: browsers ask for `/favicon.ico`, crawlers for `/robots.txt`, language
model agents for `/llms.txt`, security researchers for `/.well-known/security.txt`, API tooling
for `/.well-known/api-catalog`. Each is a 404 and a line of noise in the logs; worse, an API that
does not say `Disallow: /` may be crawled, and a researcher who finds a hole has no address to
report it to.

**In NestJS.** `@nestjs/serve-static` serves a folder, and a team writes the files by hand, or a
controller per file. The standards' details (the root path outside the global prefix, the
`Expires` of security.txt, the linkset media type and `Link` header of the API catalog, which API
documents are really served in this environment) are each team's own code.

**What Leyyo offers.** `WebHost` in the container next to `HttpServerHost` serves the six files at
the root of the host, outside the context path: Leyyo's icon, a `robots.txt` that keeps crawlers
out (RFC 9309), an `llms.txt` made from the service's name, `TITLE`, version and its served API
documents (llmstxt.org; `/llms-full.txt` with the documents' text behind `WEB_LLMS_FULL`), a
`security.txt` (RFC 9116) as soon as `WEB_SECURITY_CONTACT` is set, with an `Expires` that moves
once a day, and an API catalog (RFC 9727, a linkset of RFC 9264) with its
`Link: rel="api-catalog"`. A file of the application in `src/assets/web/` wins over the default
and is served even where the default is off.

```bash
WEB_SECURITY_CONTACT=security@example.com,https://example.com/report
WEB_SECURITY_POLICY=https://example.com/security-policy
```

**What it brings.**

- No 404s and no log lines for the files every client asks for.
- An API is not indexed unless the team ships its own `robots.txt`.
- A security contact with one key; a bare e-mail address becomes `mailto:`.
- Agents and API tooling find the documents the service really serves, and only those: a
  document not served in production (`API_DOC_IS_SERVED`) is never named.
- Public, cached answers (`WEB_MAX_AGE_SECONDS`) with an `ETag` and 304, so a CDN can hold them.

**Why it is shaped this way.** The standards fix the paths at the root of the host, so the files
sit outside the context path and run no middleware; behind the path of a gateway they would never
be read. The links are root-relative, so a forged `Host` header changes nothing. The files of a
web application (a manifest, a sitemap) belong to that application, not to a back-end package.

**app-u171** app-t169, app-t170

## At parity with NestJS

- **Local events** (`@leyyo/app-events`): `defineLocalEvent`, `localEvents.emit`,
  `@OnLocalEvent`, attached after the bootstrap hooks and removed after the drain. Leyyo adds a
  typed event object (the data type travels with the name) and a checked dotted name;
  `@nestjs/event-emitter` is at least as capable, with wildcards and namespaces that Leyyo does
  not have.
- **Prometheus metrics** (`metrics.createCounter(...)`): `@prometheus-io/client`, the
  successor of the prom-client that `@willsoto/nestjs-prometheus` uses, with the same API; the gains are the token and the labels described above.

**app-u34**
