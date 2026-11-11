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

## Hub

- [5][low] Answer a `@Render` route that is off for maintenance with an HTML body (the user,
  2026-11-10): 503 with the page the command brings, or the application's maintenance template;
  after common-mono todo [27] (`@Render` of leyyo/server-mono).

## Config

- [4][mid] Build the settings server as the config server, on `@leyyo/app-config` (decided on
  2026-11-06): one remote source for config and settings. The design proposed on 2026-11-12 is
  section 1 of `docs/design.md`; decide its open points (1.6) first.
