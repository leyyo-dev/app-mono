<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                     ░██                 ░██
                                     ░██                 ░██
 ░██████  ░████████ ░████████        ░████████ ░██    ░██░████████
      ░██ ░██    ░██░██    ░██░██████░██    ░██░██    ░██░██    ░██
 ░███████ ░██    ░██░██    ░██       ░██    ░██░██    ░██░██    ░██
░██   ░██ ░███   ░██░███   ░██       ░██    ░██░██   ░███░███   ░██
 ░█████░██░██░█████ ░██░█████        ░██    ░██ ░█████░██░██░█████
          ░██       ░██
          ░██       ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/app-hub

The areas of the hub (`docs/hooks.md` of leyyo/common-mono, section 6) beyond the core contract,
one folder each. The feature packages stay free of the hub; an application registers only the
areas it wants, at startup.

```bash
npm install @leyyo/core @leyyo/app-hub
```

```ts
import { hubAreas } from '@leyyo/app-hub';
import { logLevels } from '@leyyo/log-levels';
import { configChanges, settingsChanges } from '@leyyo/app-config';

hubAreas.errors(); // the errors the central application watches (errorHub)
hubAreas.messaging(); // pause and resume of readers (broker, queue, pubsub, mqtt)
logLevels.install();
hubAreas.logger(logLevels); // the levels the central application sets, into the OTA layer
hubAreas.config(configChanges, settingsChanges); // the values it sets (@leyyo/app-config)
```

| Area              | Folder          | What it does                                                                                                               |
| ----------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `errors`          | `src/errors`    | `errors.watch-changed` names the watched errors; each one created goes up as `errors.raised`                               |
| `logger`          | `src/logger`    | declares the loggers; `logger.levels-changed` and `logger.levels` feed the OTA layer of a levels package                   |
| `{area}-commands` | `src/messaging` | `{area}.pause-reader` / `resume-reader` pause and resume the readers of a messaging area; `{area}.paused-readers` at start |
| `config`          | `src/config`    | declares the schemas (sealed, secret, open fields); `config.values-changed` and `config.values` feed an applier of changes |

An error created while one is being told (by the transport or its library, at once or in the work
the send starts) is never watched, so a failing transport cannot feed the watcher with itself.

| Variable                           | Default |                                                                                                          |
| ---------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `HUB_ERRORS_SHOULD_FETCH_ON_START` | `true`  | take the watched errors when the pod starts                                                              |
| `HUB_LOGGER_SHOULD_FETCH_ON_START` | `true`  | take the levels set centrally when the pod starts                                                        |
| `HUB_MESSAGING_COMMANDS`           | empty   | the messaging areas whose readers take the commands (`broker;queue`)                                     |
| `HUB_CONFIG_SHOULD_FETCH_ON_START` | `true`  | take the values set centrally when the pod starts                                                        |
| `HUB_ERRORS_CAN_WATCH`             | `false` | let the central application name the errors to watch (off: not listened to)                              |
| `HUB_ERRORS_MAX_WATCHED`           | `1000`  | the names of errors watched at most; a name past it is skipped with a warning                            |
| `HUB_LOGGER_CAN_SET_LEVELS`        | `false` | let the central application set the levels (off: not listened to)                                        |
| `HUB_CONFIG_CAN_CHANGE`            | `false` | let the central application change config values (off: not listened to)                                  |
| `HUB_{AREA}_SIGNING_KEY`           | none    | the area's own signing key (`LOGGER`, `ERRORS`, `CONFIG`); `HUB_SIGNING_KEY` of `@leyyo/core` without it |
| `HUB_{AREA}_PREVIOUS_SIGNING_KEY`  | none    | the key before it, accepted while a rotation runs                                                        |

The areas that change what a service does are off by default; a change they apply is written
before it applies, at `warn`, through the audit logger `leyyo.audit.hub` (tagged `audit`). The
messages are signed: see section 2 of `docs/design.md` and section 6.12 of `docs/hooks.md` in
leyyo/common-mono. What the areas send up (`config.results`, `errors.raised`) is signed with
`HUB_REPORT_KEY` of `@leyyo/core` when it is set, as everything a service sends up.
