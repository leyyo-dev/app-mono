# Todo

## Infra

- [2][low] Add an option to serve the `/infra` routes on a port of their own (proposed
  2026-11-10; `management.server.port` of Spring Boot Actuator): the probes of Kubernetes and
  Prometheus call that port, the Service opens only the main one, so `/infra` cannot be reached
  from outside whatever stands in front of the service. One port stays the default. Decide
  whether it belongs here or to `@leyyo/server` of leyyo/server-mono (a second listener of the
  HTTP server provider).

## Hub

- [5][low] Answer a `@Render` route that is off for maintenance with an HTML body (the user,
  2026-11-10): 503 with the page the command brings, or the application's maintenance template;
  after common-mono todo [27] (`@Render` of leyyo/server-mono).

## Config

- [4][mid] Build the settings server as the config server, on `@leyyo/app-config` (decided on
  2026-11-06): one remote source for config and settings. The design proposed on 2026-11-12 is
  section 1 of `docs/design.md`; decide its open points (1.6) first.
