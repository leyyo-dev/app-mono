<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░██████  ░████████ ░████████
      ░██ ░██    ░██░██    ░██
 ░███████ ░██    ░██░██    ░██
░██   ░██ ░███   ░██░███   ░██
 ░█████░██░██░█████ ░██░█████
          ░██       ░██
          ░██       ░██

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/app-mono

Application-level packages of the Leyyo platform for Node.js: what every service needs around its
own code. The core (`@leyyo/core`) lives in leyyo/common-mono and the server (`@leyyo/server`) in
leyyo/server-mono; both are installed from the registry. Each workspace versions on its own.

| Workspace     | Folder                     | Package                    | What it is                                                                                                             |
| ------------- | -------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| types         | `workspaces/types`         | `@leyyo/app-types`         | the types shared with front ends: the bulk request, the config server's values and results (`x-js-component`)          |
| infra         | `workspaces/infra`         | `@leyyo/app-infra`         | health probes, Prometheus metrics and graceful shutdown (`x-be-component`)                                             |
| otel          | `workspaces/otel`          | `@leyyo/app-otel`          | OpenTelemetry traces: a span per call, trace context, OTLP (`x-be-component`)                                          |
| bulk          | `workspaces/bulk`          | `@leyyo/app-bulk`          | bulk requests through the routes of `@leyyo/server` (`x-be-component`)                                                 |
| events        | `workspaces/events`        | `@leyyo/app-events`        | in-process events and `@OnLocalEvent` listeners (`x-be-component`)                                                     |
| analytics     | `workspaces/analytics`     | `@leyyo/app-analytics`     | product analytics: chosen events to PostHog, Segment, Mixpanel or Amplitude (`x-be-component`)                         |
| config        | `workspaces/config`        | `@leyyo/app-config`        | changes of config and settings while running, remote sources, secret stores (`x-be-component`)                         |
| config-client | `workspaces/config-client` | `@leyyo/app-config-client` | the client of the config server, with a memory server for tests (`x-be-component`)                                     |
| config-aws    | `workspaces/config-aws`    | `@leyyo/app-config-aws`    | AWS Secrets Manager as a source of secret fields (`x-be-component`)                                                    |
| config-gcp    | `workspaces/config-gcp`    | `@leyyo/app-config-gcp`    | GCP Secret Manager as a source of secret fields (`x-be-component`)                                                     |
| config-azure  | `workspaces/config-azure`  | `@leyyo/app-config-azure`  | Azure Key Vault as a source of secret fields (`x-be-component`)                                                        |
| config-vault  | `workspaces/config-vault`  | `@leyyo/app-config-vault`  | HashiCorp Vault and OpenBao (KV version 2) as a source of secret fields (`x-be-component`)                             |
| hub           | `workspaces/hub`           | `@leyyo/app-hub`           | hub areas beyond the core: watched errors, logger levels, config values, error report rules (`x-be-component`)         |
| web           | `workspaces/web`           | `@leyyo/app-web`           | the files at the root of the host: favicon.ico, robots.txt, llms.txt, security.txt, the API catalog (`x-be-component`) |

## Commands

| Command                    | What it does                                             |
| -------------------------- | -------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests        |
| `npm run build`            | builds every workspace into its `dist/`                  |
| `npm test`                 | runs the tests of every workspace                        |
| `npm run test:dist`        | runs the tests against the built `dist/` output          |
| `npm run fix`              | formats and fixes lint problems                          |
| `leyyo commit "<message>"` | commits everything, raising the build number when needed |
| `leyyo publish`            | pushes, tests, builds and publishes what Verdaccio lacks |
