# Todo

## Infra

- [2][low] Add an option to serve the `/infra` routes on a port of their own (proposed
  2026-11-10; `management.server.port` of Spring Boot Actuator): the probes of Kubernetes and
  Prometheus call that port, the Service opens only the main one, so `/infra` cannot be reached
  from outside whatever stands in front of the service. One port stays the default. Decide
  whether it belongs here or to `@leyyo/server` of leyyo/server-mono (a second listener of the
  HTTP server provider).

## Config

- [4][mid] Build the config server in impala-rd, with how a service and the server prove who they
  are (postponed by the user on 2026-11-13 to the end, with the other impala-rd work). The leyyo
  side is built: `@leyyo/app-config-client`, the contract of `@leyyo/app-types`, the hub channels
  (`docs/design.md`, section 1).

## CQRS

- [8][low] Send a command to another service (`@leyyo/app-cqrs`, 2026-11-13): asynchronously through
  a queue of leyyo/queue-mono (the command class as the job data, its handler run by a worker of
  the other service) and synchronously over HTTP through a remote of leyyo/http-mono (the result
  comes back); `commands.send` stays the one call, the route of a command is set by the
  application. Decide how a command class is shared between the services (a `{name}-types`
  package) and how the start checks treat a command whose handler lives elsewhere.
