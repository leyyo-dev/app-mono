# Todo

## Infra

- [1][mid] Serve `/infra/info` (asked 2026-11-10): who the service is and how long it has been
  up, as a route of `InfraController` next to the probes.
  - Start from `ServiceInfo` of `health/service-info.ts` (`name`, `environment`, `region`,
    `gitCommit`, `buildTime`, `hostname`, `startedAt`), today only inside the answer of
    `/infra/ready`. Keep one source, `serviceInfoReader`: decide whether `/infra/ready` keeps
    the info or only the checks.
  - Add `version` (the application's package), `uptimeSeconds`, the version of `@leyyo/core` and
    the stage of the lifecycle (ready, draining).
  - Add the Kubernetes node, the namespace and the pod's address. A pod does not know them: they
    come as environment variables from the Downward API (`spec.nodeName`, `metadata.namespace`,
    `status.podIP`), so the yaml of the leyyo `k8s` rule gets them too.
  - Keep what `ServiceInfo` leaves out on purpose (the Node.js version, the platform, the pid),
    unless `/infra` is known to be closed from outside ([2]).
  - Feed the declarations the hub sends upstream (`service`, `pod`, `version`) from the same
    reader.
  - Later: let a package add a part of its own (open connections, the jobs of a scheduler), as
    the `info` of Spring Boot Actuator does.
- [2][low] Add an option to serve the `/infra` routes on a port of their own (proposed
  2026-11-10; `management.server.port` of Spring Boot Actuator): the probes of Kubernetes and
  Prometheus call that port, the Service opens only the main one, so `/infra` cannot be reached
  from outside whatever stands in front of the service. One port stays the default. Decide
  whether it belongs here or to `@leyyo/server` of leyyo/server-mono (a second listener of the
  HTTP server provider).
