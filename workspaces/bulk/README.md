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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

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

The answer is always 200, with the results by the same keys; each result has its own `status`,
`statusMessage`, `headers` and `body`, and an entry that fails fails alone. The shapes are
`BulkRequestBody` and `BulkResponseBody` of `@leyyo/app-types`, shared with front ends.

- `path` is below the context path of the service; the query goes in `query`, never in `path`.
- Every entry inherits the headers of the bulk request (authorization, correlation id,
  language, ...) except those of its body and connection; its own `headers` win.
- An entry never calls the bulk endpoint itself (`NestedBulkError`, 400 for that entry).
- An entry never reaches Leyyo's own endpoints: a path under `/leyyo/` (docs, hooks, CQRS, ...)
  or under the base path of a controller whose FQN starts with `leyyo.` (the probes, `info` and
  metrics of `@leyyo/app-infra`, wherever `INFRA_HEALTH_PATH` / `INFRA_METRICS_PATH` put them) is
  answered with `RouteNotFoundError` (404) for that entry and never runs.
- A body that is not entries by key is `BulkBodyInvalidError` (400), more entries than
  `BULK_MAX_ENTRIES` `BulkTooLargeError` (413). The body size is the HTTP server's limit.

| Key                | Default | Meaning                          |
| ------------------ | ------- | -------------------------------- |
| `BULK_MAX_ENTRIES` | 50      | the most entries of one request  |
| `BULK_CONCURRENCY` | 10      | entries handled at the same time |
