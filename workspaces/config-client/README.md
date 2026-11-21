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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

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
- The call goes through the HTTP client the application attached, with its authorization.
- When the server cannot be reached the service starts on the layers below, logs
  `config server down` once and tries again in the background (an optional connection); once it
  answers, its values are applied like a change while running (`actor: config-server`).
- Changes while running and the results of every pod go on the hub (`hubAreas.config` of
  `@leyyo/app-hub`, `config.values-changed` and `config.results`).
- `ConfigServerMemory` of `@leyyo/app-config-client/testing` answers through
  `MemoryHttpClientProvider` of `@leyyo/http/testing`: `.set(service, environment, values)`, `isDown`.
