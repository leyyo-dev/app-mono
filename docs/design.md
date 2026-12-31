# Design

## 1. Settings and config server (todo [4])

Proposed on 2026-11-12, after the decision of 2026-11-06 that the settings server is the config
server: one remote source for config (`@Config`) and settings (`@Settings`). The leyyo side is
built (2026-11-13): the client `@leyyo/app-config-client` with its memory server, the contract in
`@leyyo/app-types`, the hub channels of `@leyyo/app-hub`. The server is an application of
impala-rd, built later (1.6).

### 1.1 Parts

| Part        | Where                                                                             | Does                                                                    |
| ----------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Client      | `@leyyo/app-config-client` on `@leyyo/app-config` (this repository)               | loads the values at start, applies pushed changes, publishes the schema |
| Hub channel | `@leyyo/app-hub` (config area, `hubAreas.config(configChanges, settingsChanges)`) | carries the changes to the pods and the schema to the server            |
| Server      | an application, not a library (1.6)                                               | keeps the values per service and environment, the history, the rollback |

### 1.2 At start

1. The values a pod starts with come in this order, a later layer winning over an earlier one:
   config: defaults in code < config files < environment variables < the server < changes while
   running; settings, which read no environment variables: defaults in code < the settings file,
   mounted on a cluster (`k8s.8`) < the server < changes while running.
2. The client is a `RemoteValuesSource` given to `configChanges.useRemote(...)` and
   `settingsChanges.useRemote(...)`, loaded at the bootstrap stage: one HTTP call through
   `@leyyo/http`, `GET /services/{basic-name}/values?environment=...`, answered as values by
   section and key (`{ "leyyo.entity.WorkerSettings": { "batchSize": 200 } }`). Secret and sealed
   fields and environment keys of the answer are left out and logged by name (2026-12-24).
3. When the server cannot be reached, the pod starts with the layers below it: the mounted
   ConfigMap is the last copy the deploy wrote. The start is logged once as `config server down`
   and the client tries again in the background (the `connections` of `@leyyo/core`, an optional
   connection); once it answers, its values are applied like a change while running.
   A value that does not fit is treated the same way, per section: the section keeps the layers
   below, the pod starts, and the refusal goes up on `config.results` once the hub is up. One wrong
   value in the center must not keep every new pod from starting (2026-12-31). A secret store stays
   all or nothing: a missing secret has no layer below that is right.
4. After the start the client sends the schema of the service (`configChanges.schema()`,
   `settingsChanges.schema()`): every section and field, whether it is sealed, secret or open
   (someone listens), its type, its limits as JSON Schema keywords and its default in code (never
   of a secret). There is no description: the code holds it only as a comment, which is gone at run
   time. The server offers only the open fields for change and shows the others
   read only.

### 1.3 Changes while running

1. The server sends a change on the hub channel of the config area, with the service, the
   environment, a version (rising per service) and who made it (`actor`, `reason`). A pod skips a
   change for another environment than its `HUB_SERVICE_ENVIRONMENT`, and one that names an
   environment while it has no code of its own (logged at warn): a change meant for a test
   environment must not reach a production pod over a shared broker. A change without an environment
   is for all of them.
2. Every pod of the service applies it with `configChanges.apply(...)` /
   `settingsChanges.apply(...)` (sealed and secret keys dropped, the section checked as a whole,
   listeners run, a failing one or one slower than `CONFIG_CHANGES_HANDLER_TIMEOUT_MS` rolls the
   section back); a version not newer than the last applied one is skipped, an older one logged
   at warn. A version is a safe whole number, 0 or more; anything else is a wrong shape. A server
   that restarts with a lower counter is followed again by each pod at its next start (its resync
   takes the whole state while nothing is applied).
3. Each pod answers its results (`applied`, `unchanged`, `refused`, `rolled-back`) on the channel;
   the server shows them per pod. A refused or rolled-back change on any pod is shown, never
   retried by itself.
4. A pod that missed a change (down, started later) gets the current values at its next start
   (1.2); the hub's resync gives it the newest version while running.

### 1.4 Secrets

The server never stores secrets. Secret fields keep coming from the environment and the mounted
secrets; they change only by a rotation (`isRotation: true` of `apply`), sent by the vault side,
never typed into the server.

A secret store is a source next to them (app-13, 2026-12-18): `secretSources.use({ store, secrets })`
of `@leyyo/app-config` names a secret per secret field, by section path and key
(`{ 'shop.db': { password: 'prod/db#password' } }`, `#` a field of a JSON secret), or by the
environment key of the field (`{ SQL_POSTGRES_PASSWORD: 'prod/db#password' }`).

- By environment key (2026-12-31): no config of leyyo's own drivers has a path, so a store could
  not fill `SQL_POSTGRES_PASSWORD`, `HUB_REPORT_KEY` or `PROTECT_MASTER_KEYS`. The environment key
  is the one name every field has, forks of named connections included, so it is what binds.
  - `secretSources.use` tells the core the keys (`config.$leyyo.expectLate`). A section that misses
    only such keys waits instead of failing the first load; `endLate`, after the remote sources
    loaded, builds the waiting sections strictly in one pass.
  - A field without `@Secret` is taken only beside a secret one of its section from the same secret
    (the user of a password), so a secret never lands in a field that is shown.
  - The extension of the config runs before every other bootstrap extension
    (`LifecycleExtension.isFirst`), whatever the import order.
  - While running, a section with a `@Sealed` field among the rotated ones keeps all of them until
    the next start (one `warn`): a new password is never used with the old user.
  - The param of the secret errors is `secretName`, since the logs mask a param whose name ends
    with `secret`.

- The contract (`SecretStore`: `name`, `read(secret)` giving the text and a version) is in
  `@leyyo/app-config`; each store is a workspace of its own, so an application installs one SDK:
  `@leyyo/app-config-aws` (Secrets Manager, `VersionId`), `-gcp` (Secret Manager, the version's
  name), `-azure` (Key Vault, the version id), `-vault` (Vault or OpenBao KV version 2 through an
  HTTP client of `@leyyo/http`, the version number). The application builds the SDK client with its
  region and credentials; the store never reads credentials itself.
- The values load at bootstrap as a remote layer (`configChanges.useRemote`), all or nothing; a
  store fills by path only fields marked `@Secret` and `@ConfigKey`
  (`leyyo.config.secrets.not-secret` otherwise), so a secret never lands in a field that is shown.
- Rotation: every `CONFIG_SECRETS_REFRESH_MS` (5 minutes; `0` off) each secret is read again and
  one whose version changed (a digest of the value when the store gives no version) is applied with
  `isRotation: true`, its store's name as the actor. `secretSources.refresh()` does the same at
  once, for a rotation event. A secret that cannot be read keeps its value and is logged; a
  rotation refused or rolled back is tried again at the next refresh.
- A value never reaches logs, errors or the hub: the sources keep only versions or digests, the
  logs of a rotation mask it, `configChanges.schema()` has no values, and a JSON
  secret without the field fails with `SecretFormatError` without the parse error (it quotes the
  text).
- An isolated worker reads no store; the main thread forwards its changes.
- On a real server (2026-12-23): the Vault store ran against HashiCorp Vault 2.2.3 (`ly-vault` of
  leyyo/docker-compose; app-t270 … app-t274, recorded in `docs/real-runs.json`). What it showed:
  the server answers 404 for a secret, a version or a mount that is not there and for a deleted
  version, 403 for every token it refuses and for a path outside a policy (also when the secret is
  not there), 400 for a version that is no number; the store passes the HTTP client's error on
  and `secretSources` wraps it in `SecretReadError` with it as the cause, so one class stays the
  answer of the sources and the cause tells the case. Decisions of the agent that ran it: the
  store takes an answer only with the version number of KV version 2 (a version 1 mount with a
  secret named `data/...` answers 200 in almost the same shape, and was read before); the fake KV
  engine of the tests answers as the server does (it gave 404 for an unknown token and 200 without
  fields for a version that is not there). AWS, GCP and Azure have not run on a real account.
- The fakes of the three clouds (app-275, 2026-12-23; decisions of the agent that wrote them):
  they answered a missing secret with an empty success, which no real service does, so not-found,
  denied and unreachable were untested. Each fake now sits below the real SDK client instead of
  replacing it: Secrets Manager and Key Vault in memory behind the client's HTTP handler
  (`requestHandler`, `httpClient`; AWS JSON 1.1 and the Key Vault REST bodies, with its token
  challenge), Secret Manager as a gRPC server of the test made from the SDK's protos. The SDK
  makes the errors itself, so the tests see what an application sees: `ResourceNotFoundException`,
  `InvalidRequestException` (marked for deletion) and an `AccessDeniedException` by name; gRPC
  `NOT_FOUND`, `FAILED_PRECONDITION` (disabled, destroyed) and `PERMISSION_DENIED`; `RestError`
  404 `SecretNotFound` and 403 `Forbidden`. Unreachable is a closed port of the machine, with
  the real network stack of each SDK. No driver changed: each already passed the SDK's error on
  and `secretSources` wraps it; their check for an answer without a value stays for what the
  SDK's types allow. What the run showed and is documented, not changed: an unreachable GCP
  service is retried by google-gax for 60 s and ends as `DEADLINE_EXCEEDED`, so it holds a start
  that long unless the application's client has a shorter `timeout_millis`; Azure retries three
  times (about 5 s), AWS makes three attempts at once; and the cause of an Azure failure is
  always named `RestError` in a log line, so only its message tells not-found from denied. The
  answers of the fakes come from the API references and the SDKs' types, not from a run: they
  stay fake-only until an account is at hand (app-13).
- A `#field` that is a number or a boolean is its text (app-275; decided by the user,
  2026-12-23). Before, only a text field was taken and `"port": 5432`, as the RDS secrets of AWS
  have it, was a `SecretFormatError`. The one reader of every store (`_pick` of `secretSources`;
  the stores only hand over the secret's text) now takes a number and a boolean with
  `String(...)`: `5432`, `true`, `false`; the field of the config converts the text as it does a
  value of the environment. Sub-decisions of the agent, on the user's proposal: a boolean is
  taken like a number; `null`, an object and an array stay a `SecretFormatError` (no text says
  what they are, and an object is what the secret without `#` is for); a number that
  `JSON.parse` read as `Infinity` (`1e400`) is refused too, since `Infinity` was never written.
  Documented, not fixed: the number is a double by the time it is read, so its text is
  JavaScript's (`1.50` gives `1.5`, `1e21` gives `1e+21`) and a whole number beyond 2^53 has
  lost its last digits (`9007199254740993` gives `9007199254740992`); reading the digits from
  the raw text would need a JSON parser of our own for the secret, and such a value belongs in
  the secret as a text. The message of `SecretFormatError` names the three kinds it takes
  (app-t282; app-t287 on `ly-vault`).
- The cloud stores bound a read (app-275; decided by the user, 2026-12-23: `GoogleSecretStore`
  gets `timeoutMs`, and the siblings where they are unbounded). What each SDK does by default,
  read in the installed versions: google-gax 6.18 retries `UNAVAILABLE` until the method's time
  limit, 60 s; the AWS SDK 3 (`defaultsMode: 'legacy'`) sets neither a connection nor a request
  timeout and makes 3 attempts, and its `requestTimeout` only logs a warning unless
  `throwOnRequestTimeout` is set (the README told to set `requestTimeout`, which did not bound
  anything; corrected); the Azure pipeline has its request timeout off and retries 3 times. So
  a refused connection ends fast on AWS and Azure, and an endpoint that takes the connection and
  never answers held all three for good or for 60 s. Vault is bound already: every client of
  `@leyyo/http` must have a `timeoutMs`. Sub-decisions of the agent:
  - One mechanism, `SecretReadLimit` of `@leyyo/app-config` (exported, so a store of an
    application can use it): a timer around the whole read, the tries of the SDK included, an
    `AbortSignal` handed to the SDK (`abortSignal` of AWS and Azure, `signal` of the gax call
    options) so the call is cancelled, and a race, so the read ends also when a client ignores
    the signal.
  - The error is `SecretTimeoutError` (504, a class of its own by `err.1.2`), the cause of the
    `SecretReadError` of the sources like every other failure of a store; not the SDK's abort
    error, which says only that somebody cancelled.
  - The default is 10 s in all three (no sibling had a timeout to take the default from; the
    Vault tests and ioredis's connect use 10 s, and Azure's own three retries of a refused
    connection, about 5 s, fit into it and keep their clearer error). `0` sets no limit.
  - The application's `clientConfig` is not replaced: the gax call option `timeout` would set
    the total, the first and the longest try of the call and so override `timeout_millis` and
    the retry parameters of the application; the store passes only the signal. A shorter limit
    of the client ends the read sooner with the SDK's error; a longer one is cut at
    `timeoutMs`, and `timeoutMs: 0` leaves the client alone. This is the reading taken of "the
    clientConfig still wins": the store cannot see whether a client was given call settings.
  - A wrong `timeoutMs` is `leyyo.config.secrets.invalid-timeout`, at the constructor.
    Verified on the fakes below the real SDK clients and on TCP servers of the test with each
    SDK's own network stack (app-t283 … app-t286); no account yet (app-13).
- A test run the machine sleeps through (app-275, 2026-12-23): app-t165 (otel, 186 s) and
  app-t92 (hub) failed together in the recording runs, in a clean environment (`env -i`). No
  variable makes the difference: the suite passes in the same clean environment in 4 s, and with
  `OTEL_*`, proxy and DNS-order variables set against it. Both runs started inside a dark wake of
  the machine (on battery, lid closed) and it went back to maintenance sleep seconds later (`pmset
-g log`: 15 s and 105 s, the durations of the two runs); the two tests were the ones waiting on
  a timer. The product does not hang on a collector that is away: the export and the stop are
  bound by `OTEL_EXPORTER_OTLP_TIMEOUT` (app-t166). Nothing changed in code; recording runs keep
  the machine awake.

### 1.5 The server

- Keeps the values per service and environment, every change with its version, actor, reason and
  time, and the results of each pod.
- Rollback is a new change back to the values of an older version, never an edit of history.
- Shows the schema the services published, so only open fields can be changed, with their types
  and rules.
- Writes the values a deploy needs into the ConfigMap's `settings.json` (`k8s.8`) on request, so
  the mounted copy of 1.2.3 stays close to the server.

### 1.6 Decided (2026-11-13)

- The server is an application of impala-rd, like the text server; leyyo ships the client, the
  contract (`ConfigServerValues`, `ConfigResultsReport` of `@leyyo/app-types`), the hub channels
  and `ConfigServerMemory` for tests. It is built with the other impala-rd work, at the end.
- How a service and the server prove who they are waits for that work too. Until then the client
  calls through the HTTP client the application attached (`configServer.use({ client })`), with
  the authorization of that client; the changes come on the hub, signed since 2026-11-15
  (section 2).
- The order of 1.2.1 stands: the server above the mounted file, which is the last copy the
  deploy wrote.
- A change refused or rolled back on some pods is not rolled back on the others: every pod tells
  its results on `config.results` and the server shows them; a rollback is a new change.

### 1.7 The contract

| Where                                                            | Data                                                                     |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /services/{service}/values?environment=...`                 | `ConfigServerValues`: `{ version, config?, settings?, actor?, reason? }` |
| hub `config.values-changed` (broadcast), `config.values` (start) | `ConfigServerValues` with `service`                                      |
| hub `config.results` (upstream)                                  | `ConfigResultsReport`: `{ service, pod, version, results }`              |
| hub `config.declared`                                            | the schema of 1.2.4                                                      |

## 2. The hub areas: opt-in, signed, audited (decided 2026-11-15)

Until 2026-11-15 the downstream channels of the hub had no authentication: whoever could publish
to the broker could send `logger.levels-changed` `{"levels":{"*":"silent"},"version":1}` and
silence every service (the audit line of the change was written after it, so the change swallowed
its own line), `errors.watch-changed` `{"on":["*"]}` to make every pod publish every error, or
change config values. The user decided (2026-11-15, option 1 plus "think about per-type keys");
the core part is section 6.12 of `docs/hooks.md` in leyyo/common-mono.

- **Opt-in.** The areas of `@leyyo/app-hub` that change what a service does are off by default,
  like the HTTP maintenance (`HTTP_MAINTENANCE_CAN_SWITCH_FROM_HUB`) and the cache clears:

  | Area   | Setting                     | Off: not listened to, not asked at start |
  | ------ | --------------------------- | ---------------------------------------- |
  | logger | `HUB_LOGGER_CAN_SET_LEVELS` | `logger.levels-changed`, `logger.levels` |
  | errors | `HUB_ERRORS_CAN_WATCH`      | `errors.watch-changed`, `errors.watched` |
  | config | `HUB_CONFIG_CAN_CHANGE`     | `config.values-changed`, `config.values` |

  The declarations go up either way; the messaging commands were opt-in already
  (`HUB_MESSAGING_COMMANDS`). Registering an area in code (`hubAreas.logger(...)`) only makes it
  possible; the deployment turns it on.

- **Signed.** The hub of `@leyyo/core` checks the signature of every downstream message and resync
  answer before an area sees it, with `HUB_SIGNING_KEY` (HMAC-SHA256 over the channel, the
  version, the time and the canonical payload; a previous key for rotation; a 5 minute window;
  replays refused). Each area may have its own key in its section: `HUB_LOGGER_SIGNING_KEY`,
  `HUB_ERRORS_SIGNING_KEY`, `HUB_CONFIG_SIGNING_KEY` (and `..._PREVIOUS_SIGNING_KEY`), given to the
  core through `HubArea.signingKeys()`. Per-area keys are optional: they only add separation when
  different publishers publish different areas (a config server that holds only the config key
  cannot silence the logs); with one central application one key is enough.
- **Reports signed too** (audit 3, 3.2, 2026-11-15). What the areas send up themselves,
  `config.results` and `errors.raised`, goes through `hubSigning.signReport(channel, data)` before
  `transport.send`, like the declarations and resyncs the core sends: with `HUB_REPORT_KEY` set the
  central application opens every upstream message with `hubSigning.openReport` and refuses an
  unsigned one, so before this the config results and the watched errors were dropped there
  silently. Without the key they go unsigned, as before. A key too short to sign with
  (`leyyo.core.hub.signing-key-short`) fails only the report, logged as the failed send is.
- **Watched errors folded** (audit 3, R1, 2026-11-16). With `*` (or a common class) watched, every
  error created was one message on `errors.raised`: during an outage (a database down at 1 000
  requests a second) 1 000 hub messages a second, plus a warning for each failed send. Now the
  errors of one name are folded per window (`HUB_ERRORS_WINDOW_MS`, 10 s): the first goes up at
  once, the rest of the window as one message with `count` and `firstAt`; over every name a pod
  sends at most `HUB_ERRORS_MAX_PER_SECOND` (20) messages a second, and an error past it waits in
  its window. `count` and `firstAt` are optional fields of `ErrorRaised`; a central application
  that ignores them sees one error per window.
- **Audited before applied.** A change of the levels, of the watched errors and of the config
  values is written before it applies, at `warn`, through `leyyo.audit.hub` (tagged `audit`); the
  config line names the sections and keys only, never the values. `@leyyo/log-levels` keeps the
  over-the-air rules away from every logger under `leyyo.audit` and writes its own change line
  there too, so a `*: silent` can hide neither itself nor the changes after it.
- **Versions.** The areas still refuse a version they applied already, which the signature's
  window does not cover alone.
- **Until `@leyyo/core` and `@leyyo/log-levels` are published** with these changes, this
  repository runs on the published ones: the opt-in and the audit lines work, the signature is not
  checked (an older core ignores `signingKeys`), and a silenced audit logger stays silenced.

## 3. The files of a web root (decided 2026-11-25)

`@leyyo/app-web` (`workspaces/web`) serves the files a host is asked for at its root, so a service
answers them instead of a 404 and a line of noise in the logs. A service adds `WebHost` to its
container next to `HttpServerHost`; `leyyo new` does not add it yet. Leyyo is agnostic of front
ends: the files of a web application (`manifest.webmanifest`, `sitemap.xml`,
`/.well-known/change-password`, the mobile app links) belong to that application, not to this
package.

| Path                        | Standard            | Default                                                                                                                             |
| --------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `/favicon.ico`              |                     | Leyyo's icon                                                                                                                        |
| `/robots.txt`               | RFC 9309            | `User-agent: *` and `Disallow: /`: an API is not indexed                                                                            |
| `/llms.txt`                 | llmstxt.org         | made from the service: its name, `TITLE` (else the package.json description), version, and the links of the API documents it serves |
| `/llms-full.txt`            | llmstxt.org         | with `WEB_LLMS_FULL=true`: the same with the documents' text                                                                        |
| `/.well-known/security.txt` | RFC 9116            | only with `WEB_SECURITY_CONTACT` (`Contact` and `Expires`, `Policy` with `WEB_SECURITY_POLICY`)                                     |
| `/.well-known/api-catalog`  | RFC 9727 (RFC 9264) | a linkset: the API (the context path) as `item`, its served documents as `service-desc`; `Link: rel="api-catalog"` on its answers   |

- A file of the application with the same name in `src/assets/web/` wins over the default (the
  `ast` rule): `src/assets/web/robots.txt`, `src/assets/web/favicon.ico`. It is served even when
  the default is off (a signed `security.txt` without `WEB_SECURITY_CONTACT`). The files are read
  through `packageAssets.source`, so a bundle serves them on an edge runtime.
- The routes are added with `httpServer.addRoute` before `HttpServerHost` mounts the controllers,
  so a controller route at the same path (only possible with an empty context path) is the
  duplicate and is not added. They run none of the application's middleware: no authentication.
- Every answer is public and cached (`WEB_MAX_AGE_SECONDS`, 300) with a strong `ETag`; a matching
  `If-None-Match` gets 304. `HEAD` takes the `GET` route.
- They sit at the root of the host, not under `/leyyo/` and not below the context path: their
  standards fix the paths (RFC 9309, RFC 8615 for `/.well-known/`, llmstxt.org); the leyyo rule
  `nam.5.4` makes the exception.
- Only the API documents the HTTP server really serves are named (`API_DOC_IS_SERVED` of
  `@leyyo/doc`; off in production by default), so the files tell no more than the server shows.
- The links are root-relative paths: a file never depends on the `Host` header, which a client
  can set.
- Behind the path of a gateway (`/{basic-name}/robots.txt`) a crawler never reads them; they count
  where the service is the root of its own host. The root of the gateway answers for its own host.
