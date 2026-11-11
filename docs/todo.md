# Todo

## Infra

- [2][low] Add an option to serve the `/infra` routes on a port of their own (proposed
  2026-11-10; `management.server.port` of Spring Boot Actuator): the probes of Kubernetes and
  Prometheus call that port, the Service opens only the main one, so `/infra` cannot be reached
  from outside whatever stands in front of the service. One port stays the default. Decide
  whether it belongs here or to `@leyyo/server` of leyyo/server-mono (a second listener of the
  HTTP server provider).
- [3][mid] Make the auth of `/metrics` pluggable (the user, 2026-11-11): a hook decides whether the
  call may read the metrics and gives the `WWW-Authenticate` answer; the check of
  `INFRA_METRICS_TOKEN` (`Authorization: Bearer <token>`) stays its default, and an
  authentication scheme (`api-key`, common-mono todo [38]) can take its place.
- [7][low] Add optional connections and show them in the readiness report (the user,
  2026-11-10):
  - Every connection is required by default, caches too (clearer); the developer says
    `.optional()` where the connection is defined, on purpose:
    `CacheRedis.configure({ ... }).optional()`. There is no `.required()`. The probes read it;
    the developer writes nothing into them or into the Kubernetes yaml.
  - A required connection that cannot open stops the start, as today (`/infra/startup` stays
    503). An optional one does not (today a down Redis keeps the pod from coming up: the hosts
    open their connections with `Promise.all` at bootstrap): a warning, then new tries in the
    background; its operations fail with the area's unavailable error meanwhile, which a
    repository already answers from the store.
  - Logged on a change of state only, never per operation: once when it goes down (or cannot
    open), once when it is back. While it is known to be down its operations fail at once, without
    waiting for a network timeout. Today a repository of leyyo/entity-mono warns on every cache
    call while the cache is down (`_cacheCall` in `repo.ts`); it changes the same way.
  - `/infra/ready` shows `required: true | false` for each connection, and what uses it, found
    without the developer's work (the store of an entity's `Repo`, the broker of a `@Listener`,
    the queue of an `@OnJob`). The checks stay non-critical: a shared dependency that is down
    must not take every pod out of the service at once; the monitoring reads `required`.
    Turning the required ones into `critical` is a setting, off by default.

## Hub

- [5][low] Answer a `@Render` route that is off for maintenance with an HTML body (the user,
  2026-11-10): 503 with the page the command brings, or the application's maintenance template;
  after common-mono todo [27] (`@Render` of leyyo/server-mono).

## Config

- [4][mid] Build the settings server as the config server, on `@leyyo/app-config` (decided on 2026-11-06): one remote
  source for config and settings. The `k8s` rule already mounts the settings (`k8s.8`).
