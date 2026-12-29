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

_Shared components for building Leyyo applications._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/app-mono

Application-level packages of the Leyyo platform for Node.js: what every service needs around its
own code. The core (`@leyyo/core`) lives in leyyo/common-mono and the server (`@leyyo/server`) in
leyyo/server-mono; both are installed from the registry. Each workspace versions on its own.

| Workspace                                                                                 | Package                                                                              | What it is                                                                                                             |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| [types](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/types)                 | [`@leyyo/app-types`](https://www.npmjs.com/package/@leyyo/app-types)                 | the types shared with front ends: the bulk request, the config server's values and results (`x-js-component`)          |
| [infra](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/infra)                 | [`@leyyo/app-infra`](https://www.npmjs.com/package/@leyyo/app-infra)                 | health probes, Prometheus metrics and graceful shutdown (`x-be-component`)                                             |
| [otel](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/otel)                   | [`@leyyo/app-otel`](https://www.npmjs.com/package/@leyyo/app-otel)                   | OpenTelemetry traces: a span per call, trace context, OTLP (`x-be-component`)                                          |
| [bulk](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/bulk)                   | [`@leyyo/app-bulk`](https://www.npmjs.com/package/@leyyo/app-bulk)                   | bulk requests through the routes of `@leyyo/server` (`x-be-component`)                                                 |
| [events](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/events)               | [`@leyyo/app-events`](https://www.npmjs.com/package/@leyyo/app-events)               | in-process events and `@OnLocalEvent` listeners (`x-be-component`)                                                     |
| [analytics](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/analytics)         | [`@leyyo/app-analytics`](https://www.npmjs.com/package/@leyyo/app-analytics)         | product analytics: chosen events to PostHog, Segment, Mixpanel or Amplitude (`x-be-component`)                         |
| [config](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/config)               | [`@leyyo/app-config`](https://www.npmjs.com/package/@leyyo/app-config)               | changes of config and settings while running, remote sources, secret stores (`x-be-component`)                         |
| [config-client](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/config-client) | [`@leyyo/app-config-client`](https://www.npmjs.com/package/@leyyo/app-config-client) | the client of the config server, with a memory server for tests (`x-be-component`)                                     |
| [config-aws](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/config-aws)       | [`@leyyo/app-config-aws`](https://www.npmjs.com/package/@leyyo/app-config-aws)       | AWS Secrets Manager as a source of secret fields (`x-be-component`)                                                    |
| [config-gcp](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/config-gcp)       | [`@leyyo/app-config-gcp`](https://www.npmjs.com/package/@leyyo/app-config-gcp)       | GCP Secret Manager as a source of secret fields (`x-be-component`)                                                     |
| [config-azure](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/config-azure)   | [`@leyyo/app-config-azure`](https://www.npmjs.com/package/@leyyo/app-config-azure)   | Azure Key Vault as a source of secret fields (`x-be-component`)                                                        |
| [config-vault](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/config-vault)   | [`@leyyo/app-config-vault`](https://www.npmjs.com/package/@leyyo/app-config-vault)   | HashiCorp Vault and OpenBao (KV version 2) as a source of secret fields (`x-be-component`)                             |
| [hub](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/hub)                     | [`@leyyo/app-hub`](https://www.npmjs.com/package/@leyyo/app-hub)                     | hub areas beyond the core: watched errors, logger levels, config values, error report rules (`x-be-component`)         |
| [web](https://github.com/leyyo-dev/app-mono/tree/main/workspaces/web)                     | [`@leyyo/app-web`](https://www.npmjs.com/package/@leyyo/app-web)                     | the files at the root of the host: favicon.ico, robots.txt, llms.txt, security.txt, the API catalog (`x-be-component`) |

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
