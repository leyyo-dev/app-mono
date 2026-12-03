<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                     ░██                 ░██░██
                                     ░██                 ░██░██
 ░██████  ░████████ ░████████        ░████████ ░██    ░██░██░██    ░██
      ░██ ░██    ░██░██    ░██░██████░██    ░██░██    ░██░██░██   ░██
 ░███████ ░██    ░██░██    ░██       ░██    ░██░██    ░██░██░███████
░██   ░██ ░███   ░██░███   ░██       ░███   ░██░██   ░███░██░██   ░██
 ░█████░██░██░█████ ░██░█████        ░██░█████  ░█████░██░██░██    ░██
          ░██       ░██
          ░██       ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 bulk
🟩 http
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/app-bulk

Bulk requests of a Leyyo service: one `POST /{basic-name}/bulk` runs several requests of the
service, each through the routes of `@leyyo/server` (`httpServer.dispatch`) with the same input
pipeline, policies and errors as a request of its own, without a network. Importing the package
is enough: `BulkController` joins the application like any controller.

```bash
npm install @leyyo/app-bulk @leyyo/app-types @leyyo/core @leyyo/server
```

```json
{
  "order": { "method": "GET", "path": "/orders/7", "query": { "expand": ["lines"] } },
  "created": { "method": "POST", "path": "/orders", "body": { "title": "new" } }
}
```

A valid body is answered 200, also when its entries fail, with the results by the same keys; each
result has its own `status`, `statusMessage`, `headers` and `body`, and an entry that fails fails
alone (app-t183, app-t38). The shapes are
`BulkRequestBody` and `BulkResponseBody` of `@leyyo/app-types`, shared with front ends.

- `path` is below the context path of the service; the query goes in `query`, never in `path` (app-t39).
- Every entry runs as the caller of the bulk request: it inherits the bulk request's headers
  (authorization, cookies, correlation id, language, ...) except those of its body and
  connection, and may set only the headers `BULK_ENTRY_HEADERS` lists. Another one, or one of
  who the caller is and where the call comes from (`Authorization`, `Cookie`, `DPoP`, `Host`,
  `Forwarded`, `X-Forwarded-*`, `X-Real-Ip`, `Caller`, `traceparent`, `baggage`,
  `Correlation-Id`, ...), refuses that entry with `BulkHeaderNotAllowedError` (400); those can
  never be listed: such a `BULK_ENTRY_HEADERS` stops the start (`leyyo.bulk.header-not-allowable`; app-t43).
- An entry never sends a cookie of its own; it gets the bulk request's cookies, or only those
  `BULK_INHERITED_COOKIES` names (app-t42, app-t155). A result keeps only the headers of its answer that describe it
  (`ETag`, `Location`, `Cache-Control`, `Retry-After`, ...): a `Set-Cookie` of an entry never
  reaches the JSON body, where its `HttpOnly` cookie would be readable (app-t155).
- The header lists and checks are those of every virtual call, `virtualCallHeaders` of
  `@leyyo/common-http`, shared with the `http` messages of the coming `@leyyo/websocket-live`;
  the settings below and the error classes are bulk's own.
- Limits, so a bulk request never holds the service: an entry with more headers than
  `BULK_ENTRY_MAX_HEADERS`, or more bytes of them than `BULK_ENTRY_MAX_HEADER_BYTES`, is
  `BulkHeadersTooLargeError` (431); an entry not answered within `BULK_TIMEOUT_MS` of the bulk
  request is `BulkTimeoutError` (504) and the entries left are not run; a result that takes the
  bodies past `BULK_MAX_RESPONSE_BYTES` is `BulkResultTooLargeError` (507) without its body, and
  the entries left are not run (app-t156, app-t157, app-t158). An entry whose route streams its answer (a download, an export,
  an event stream) is measured while it is read and stopped at the bytes left
  (`httpServer.dispatch` with `maxBytes`), so it is never read into memory whole (app-t178). As
  every 5xx answer, their bodies say `leyyo.core.InternalError`; the status
  tells them apart.
- A bulk request with a single entry is answered as usual and warned of once per process
  (`leyyo.bulk.single.entry`; app-t159): it only adds the bulk round to a call its route answers directly.
- Each entry is a call of its own for the rate limits of `@leyyo/caller-limit`: it counts in the
  limit of the route it names and in the app-wide one, where the bulk call counts once too (the
  app-wide limiter is set with `pipeline.use(...)` before the routes are mounted).
- Every entry comes from the socket of the bulk request: it gets the bulk request's `peer` (the
  address every trust decision reads: `@CallerIp`, the rate limits `by: 'ip'`) and `ip` (for logs),
  which no header of an entry changes (app-t179).
- Every entry carries the correlation id of the bulk call: the bulk request's, or the one the bulk
  call made when its request came without one; an entry never sets it itself (app-t160, app-t184).
- An entry never calls the bulk endpoint itself (`NestedBulkError`, 400 for that entry; app-t38).
- An entry never reaches Leyyo's own endpoints: a path under `/leyyo/` (docs, hooks, CQRS and the like)
  or under the base path of a controller whose FQN starts with `leyyo.` (the probes, `info` and
  metrics of `@leyyo/app-infra`, wherever `INFRA_HEALTH_PATH` / `INFRA_METRICS_PATH` put them) is
  answered with `RouteNotFoundError` (404) for that entry and never runs (app-t41).
- A body that is not entries by key is `BulkBodyInvalidError` (400), more entries than
  `BULK_MAX_ENTRIES` `BulkTooLargeError` (413). The body size is the HTTP server's limit.
- The bulk route itself is a route of Leyyo (`leyyo.bulk.BulkController`): it needs no security
  of its own, each entry passes the security of the route it names.

| Key                           | Default                                                                                                                           | Meaning                                                                         |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `BULK_MAX_ENTRIES`            | 50                                                                                                                                | the most entries of one request                                                 |
| `BULK_CONCURRENCY`            | 10                                                                                                                                | entries handled at the same time                                                |
| `BULK_ENTRY_HEADERS`          | `accept`, `accept-language`, `if-match`, `if-none-match`, `if-modified-since`, `if-unmodified-since`, `idempotency-key`, `prefer` | the headers an entry may set itself                                             |
| `BULK_ENTRY_DENIED_HEADERS`   | none                                                                                                                              | more headers no entry may set, beside the fixed ones (a renamed gateway header) |
| `BULK_INHERITED_COOKIES`      | all                                                                                                                               | the cookies of the bulk request its entries get, by name                        |
| `BULK_ENTRY_MAX_HEADERS`      | 20                                                                                                                                | the most headers an entry may set                                               |
| `BULK_ENTRY_MAX_HEADER_BYTES` | 8192                                                                                                                              | the most bytes of an entry's headers                                            |
| `BULK_TIMEOUT_MS`             | 30000                                                                                                                             | the time one bulk request may take                                              |
| `BULK_MAX_RESPONSE_BYTES`     | 5242880                                                                                                                           | the most bytes of the bodies of the results                                     |
