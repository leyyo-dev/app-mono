# Todo

## Infra

- [1][mid] Finish `/infra/info` (served since 2026-11-11, `ServiceInfo` of
  `health/service-info.ts`):
  - Send `version` with the declarations the hub sends upstream; they take `service` and `pod`
    from `systemInfo` of `@leyyo/core`, the source `serviceInfoReader` reads too.
  - Let a package add a part of its own (open connections, the jobs of a scheduler), as the
    `info` of Spring Boot Actuator does.
- [2][low] Add an option to serve the `/infra` routes on a port of their own (proposed
  2026-11-10; `management.server.port` of Spring Boot Actuator): the probes of Kubernetes and
  Prometheus call that port, the Service opens only the main one, so `/infra` cannot be reached
  from outside whatever stands in front of the service. One port stays the default. Decide
  whether it belongs here or to `@leyyo/server` of leyyo/server-mono (a second listener of the
  HTTP server provider).
