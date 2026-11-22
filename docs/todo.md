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

## From the notes (user, 2026-11-17)

- [9][low] **Config and hub answers**: `config-client/src/config-server.ts` near 146 lets a `null`
  answer through (`body.version` throws a TypeError) and throws a wrong server answer as a
  `DeveloperError` (a runtime failure, g:err.1.3); `_applyLate` (near 165) applies values without
  comparing their version with the hub's; `hub/src/logger/logger-area.ts` near 67, 86 and
  `config/config-area.ts` near 111 mark a version applied before applying it; `errors/error-hub.ts`
  near 425 takes any number as a version (`hubData.isVersioned`); `events/src/local-events.ts` near
  76 awaits listeners without a time limit (audit 3, C7, S5-S7, C8).

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [10][mid] `workspaces/config/README.md` still writes `@Field('text')`, `@Field('integer')` and
  `FQN.of('Db')`; the code uses `leyyo.core.PlainText`, `leyyo.core.Integer` and a string FQN.
- [11][mid] The config-client README says late values carry `actor: config-server`; the code uses
  `values.actor ?? 'config-server'`, so an actor the server sends wins.

## From the SDK list (user, 2026-11-18)

- [12][mid] Add **feature flags on OpenFeature** (the CNCF standard): one `@leyyo/app-flags` contract
  (`flags.boolean(key, default)`, `string`, `number`, `object`) whose evaluation context comes
  from the call (user, tenant, language, the caller's fields); providers for flagd, LaunchDarkly,
  Unleash, GrowthBook and PostHog through their OpenFeature providers, and an in-memory one for
  tests. Flag changes reach every pod like config changes.
- [13][mid] Add **secret sources** for the secret fields of config: AWS Secrets Manager, GCP Secret
  Manager, Azure Key Vault and HashiCorp Vault / OpenBao, each a source next to the environment and
  the mounted files (the config server never stores secrets); refresh on rotation, and a secret
  never reaches logs, `configChanges.schema()` or the hub.
- [14][low] Add a **Sentry exporter** for the watched errors (`hubAreas.errors`): a folded error
  goes to Sentry with its params (PII redacted), the call's context and the release. Datadog, New
  Relic, Axiom and Honeycomb need no package: they read OTLP from `@leyyo/app-otel`; say so in
  its README and in `docs/use-cases.md`.
- [15][low] Add a **product analytics sink**: events of `@leyyo/app-events` chosen by name sent
  to PostHog, Segment, Mixpanel or Amplitude, with the user from the call and PII left out.

## From the NestJS comparison (user, 2026-11-22)

- [17][mid] Keep `/infra/info` and the details of `/ready` from fingerprinting the service:
  `infoDependencies = 'declared'` (`infra/src/config/infra.config.ts`) lists dependency versions on
  a public route, and `/ready` lists component names and `usedBy`. Default to none, or put them
  behind the metrics token.
- [18][mid] Export metrics through the OpenTelemetry metrics SDK (OTLP) next to Prometheus; `otel`
  exports traces only.

## Open standards (user, 2026-11-22)

- [19][mid] Send the log lines through the **OpenTelemetry logs** bridge (OTLP) next to the ECS,
  pino and stdout writers of leyyo/log-mono, joined to the span of the call; with [18], Leyyo
  exports traces, metrics and logs over OTLP.
