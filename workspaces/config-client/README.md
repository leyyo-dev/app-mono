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

                                 ░████░██
                                ░██
 ░███████  ░███████ ░████████░████████░██ ░████████
░██    ░██░██    ░██░██    ░██  ░██   ░██░██    ░██
░██       ░██    ░██░██    ░██  ░██   ░██░██    ░██
░██    ░██░██    ░██░██    ░██  ░██   ░██░██   ░███
 ░███████  ░███████ ░██    ░██  ░██   ░██ ░█████░██
                                                ░██
                                          ░███████

          ░██░██                      ░██
          ░██                         ░██
 ░███████ ░██░██ ░███████ ░████████░████████
░██    ░██░██░██░██    ░██░██    ░██  ░██
░██       ░██░██░█████████░██    ░██  ░██
░██    ░██░██░██░██       ░██    ░██  ░██
 ░███████ ░██░██ ░███████ ░██    ░██   ░████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 config-server
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/app-config-client

The client of the config server: the values of the service at start (one HTTP call through @leyyo/http), the start without the server and its return in the background; a memory server for tests

```ts
import { configServer } from '@leyyo/app-config-client';
import { HttpClient } from '@leyyo/http';

new HttpClient({ name: 'config-server', baseUrl: config.get(AppConfig).configServerUrl }).attach();
configServer.use({ client: 'config-server', environment: 'prod' });
```

- At the start: one call, `GET /services/{service}/values?environment=...`, answered with
  `ConfigServerValues` of `@leyyo/app-types`; its values are a layer of config and settings above
  the mounted settings file. The service is the name of its package.json unless given.
- The server never sets a secret (`@Secret`) or sealed (`@Sealed`) field or an environment key
  (`DB_PASSWORD`): such a value of its answer is left out and logged by name (`warn`).
  **Behaviour change (2026-12-24):** before, the answer at the start set them, though the same
  values were dropped in a change while running.
- A value that does not fit never stops the start: its section keeps the layers below, the others
  take theirs. It is logged at `warn`, and the config area of `@leyyo/app-hub` tells the server on
  `config.results` once the hub is up (app-t315, app-t317).
  **Behaviour change (2026-12-31):** before, one wrong value on the server stopped every pod that
  started (`ConfigLoadError`).
- The call goes through the HTTP client the application attached, with its authorization.
- When the server cannot be reached the service starts on the layers below, logs
  `config server down` once and tries again in the background (an optional connection); once it
  answers, its values are applied like a change while running, with the `actor` the server sends
  (`config-server` when it sends none).
  Its version goes with them: values of a version not above one the hub applied meanwhile are
  skipped, so a late answer never undoes a newer change (`version` of `configChanges.apply`).
- An answer that is not the values of a service (`null`, a version that is no whole number from 0) is a `ConfigServerAnswerError` (502): the service goes on below the server and tries again,
  as when it is down.
- This client only reads the values at start (and again once the server returns). Changes while
  running and the results of every pod travel on the hub, through the config area of
  `@leyyo/app-hub` (`hubAreas.config`, `config.values-changed` and `config.results`), not through
  this client; register it with `hubAreas.config(configChanges, settingsChanges)`.
- `ConfigServerMemory` of `@leyyo/app-config-client/testing` answers through
  `MemoryHttpClientProvider` of `@leyyo/http/testing`: `.set(service, environment, values)`, `isDown`.
