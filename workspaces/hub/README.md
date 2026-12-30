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

🟩 leyyo
🟩 app
🟩 hub
🟩 errors
🟩 config
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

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
import { errorReports } from '@leyyo/error';

hubAreas.errors(); // the errors the central application watches (errorHub)
hubAreas.messaging(); // pause and resume of readers (broker, queue, pubsub, mqtt)
logLevels.install();
hubAreas.logger(logLevels); // the levels the central application sets, into the OTA layer
hubAreas.config(configChanges, settingsChanges); // the values it sets (@leyyo/app-config)
hubAreas.errorReports(errorReports); // which errors go to the error tracker (@leyyo/error)
hubAreas.service(); // who the service is: application, component, environment, instance
```

| Area              | Folder              | What it does                                                                                                                                      |
| ----------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `errors`          | `src/errors`        | `errors.watch-changed` names the watched errors; each one created goes up as `errors.raised`                                                      |
| `logger`          | `src/logger`        | declares the loggers; `logger.levels-changed` and `logger.levels` feed the OTA layer of a levels package                                          |
| `{area}-commands` | `src/messaging`     | `{area}.pause-reader` / `resume-reader` pause and resume the readers of a messaging area; `{area}.paused-readers` at start                        |
| `config`          | `src/config`        | declares the schemas (sealed, secret, open fields; type, limits, default); `config.values-changed` and `config.values` feed an applier of changes |
| `error-reports`   | `src/error-reports` | `error-reports.rules-changed` and `error-reports.rules` set which errors, beside the mandatory ones, go to the error tracker                      |
| `service`         | `src/service`       | says who the running service is (`service.declared`), at start and again within every interval; nothing comes down                                |

An error created while one is being told (by the transport or its library, at once or in the work
the send starts) is never watched, so a failing transport cannot feed the watcher with itself (app-t86).
A report on its way up is deferred work of `backgroundWork` (`@leyyo/core`), so the stop of the
application waits for it (at most a hook's time) before the shutdown hooks close the transport; the
loop that ends the windows runs on `backgroundWork` too and never keeps the process alive
(app-t173, app-t185).

A flood of one error (a database down at 1 000 requests a second) never floods the hub: the first
error of a name goes up at once, the others of its window (`HUB_ERRORS_WINDOW_MS`) are counted, and
when the window ends one message stands for them: the last one, with `count` (how many it stands
for) and `firstAt` (app-t91). A window that counted errors opens again, so a flood that goes on is one message
per name and window. Over every name a pod sends at most `HUB_ERRORS_MAX_PER_SECOND` messages a
second; an error past it waits in its window. At most 1 000 names have an open window; past that an
error goes up on its own within the limit, or is dropped and counted in one warning. What a window
holds when the process exits is not sent.

| Variable                                  | Default  |                                                                                                                           |
| ----------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `HUB_ERRORS_SHOULD_FETCH_ON_START`        | `true`   | take the watched errors when the pod starts                                                                               |
| `HUB_LOGGER_SHOULD_FETCH_ON_START`        | `true`   | take the levels set centrally when the pod starts                                                                         |
| `HUB_MESSAGING_COMMANDS`                  | empty    | the messaging areas whose readers take the commands (`broker;queue`)                                                      |
| `HUB_CONFIG_SHOULD_FETCH_ON_START`        | `true`   | take the values set centrally when the pod starts                                                                         |
| `HUB_ERRORS_CAN_WATCH`                    | `false`  | let the central application name the errors to watch (off: not listened to)                                               |
| `HUB_ERRORS_MAX_WATCHED`                  | `1000`   | the names of errors watched at most; a name past it is skipped with a warning                                             |
| `HUB_ERRORS_WINDOW_MS`                    | `10000`  | the errors of one name in a window go up as one message (`count`, `firstAt`); `0` sends each on its own                   |
| `HUB_ERRORS_MAX_PER_SECOND`               | `20`     | the `errors.raised` messages a pod sends at most per second; past it an error waits in its window                         |
| `HUB_LOGGER_CAN_SET_LEVELS`               | `false`  | let the central application set the levels (off: not listened to)                                                         |
| `HUB_CONFIG_CAN_CHANGE`                   | `false`  | let the central application change config values (off: not listened to)                                                   |
| `HUB_ERROR_REPORTS_CAN_SET_RULES`         | `false`  | let the central application choose the errors reported (off: not listened to)                                             |
| `HUB_ERROR_REPORTS_SHOULD_FETCH_ON_START` | `true`   | take the rules set centrally when the pod starts                                                                          |
| `HUB_SERVICE_APPLICATION`                 | none     | the code of the application the service belongs to (`billing`)                                                            |
| `HUB_SERVICE_COMPONENT`                   | none     | the code of its part in the application (`api`)                                                                           |
| `HUB_SERVICE_ENVIRONMENT`                 | none     | the code of the deployment (`prod-eu`); free, unlike `DEPLOY_ENV`; also which changes are for this pod                    |
| `HUB_SERVICE_NAME`                        | none     | a name to show                                                                                                            |
| `HUB_SERVICE_INTERVAL_MS`                 | `300000` | the longest time between two announcements; at least one minute                                                           |
| `HUB_{AREA}_SIGNING_KEY`                  | none     | the area's own signing key (`LOGGER`, `ERRORS`, `CONFIG`, `ERROR_REPORTS`); `HUB_SIGNING_KEY` of `@leyyo/core` without it |
| `HUB_{AREA}_PREVIOUS_SIGNING_KEY`         | none     | the key before it, accepted while a rotation runs                                                                         |

The broadcast reader of a pod reads only the messages sent after it joined, so a change sent while
the pod starts (a log level, a watched error, a config value) reaches it only through the fetch of
`*_SHOULD_FETCH_ON_START`, which the central application answers; without an answer such a change
is lost until it is sent again.

Several environments may share one hub. A message of the areas `config`, `logger`, `errors` and
`error-reports` may name an `environment`: a pod takes it only when that is its
`HUB_SERVICE_ENVIRONMENT`, and skips it with a warning while it has no code of its own. A message
without one is for every environment. What the pod asks at start (`config.values`, `logger.levels`,
...), `config.declared` and `config.results` carry the pod's environment (app-t316). The commands of
the messaging areas do not know it yet.

The config area also tells on `config.results` the values the config server's own answer had wrong at
the start (`@leyyo/app-config-client`), once the hub is up (app-t317); it needs no
`HUB_CONFIG_CAN_CHANGE`.

The error reports area feeds `errorReports` of `@leyyo/error` (any target with `setRules`):
a message `{ version, service?, include?, exclude?, reason? }` replaces the configured
`ERROR_INCLUDE` / `ERROR_EXCLUDE` until the next change, and one without lists goes
back to them (app-t216). The names take the form of the watched errors (an FQN, `prefix.*`, `*`);
a change with a wrong name or more than 1 000 names is skipped whole. The errors answered with 5xx
and the developer errors are reported whatever the rules say.

The logger area carries the call rules of `@leyyo/log-levels` (log-69) next to the name rules:
a message of `logger.levels-changed` or `logger.levels` has `levels`, `callLevels` or both.
A value of `levels` is a level, `null`, or `{ level, expiresAt }` for a rule each pod ends itself at
that moment (milliseconds since the epoch; `@leyyo/log-levels` 2.0.21 and later, an older one
rejects it). `callLevels` (`{ when, logger?, level, ttlMs, sample? }` each) replaces the call rules of the OTA layer
(`logLevels.ota.setCallLevels`, 2.0.14 and later); a change without it keeps them, and the state
at start replaces both. The audit line counts the call rules; the levels package writes them
itself, the values of a `pii` field hashed.

The areas that change what a service does are off by default; a change they apply is written
before it applies, at `warn`, through the audit logger `leyyo.audit.hub` (tagged `audit`). The
messages are signed: see section 2 of `docs/design.md` and section 6.12 of `docs/hooks.md` in
leyyo/common-mono. What the areas send up (`config.results`, `errors.raised`) is signed with
`HUB_REPORT_KEY` of `@leyyo/core` when it is set, as everything a service sends up.

## Which services run

```ts
hubAreas.service();
```

```dotenv
HUB_SERVICE_APPLICATION=billing
HUB_SERVICE_COMPONENT=api
HUB_SERVICE_ENVIRONMENT=prod-eu
```

The service sends its `ServiceDeclaration` (`@leyyo/app-types`) on `service.declared`: `service`,
`application`, `component`, `environment`, `instance`, `startedAt`, `name` when set, and
`serviceVersion` (app-t307). It goes up at start and again within every `HUB_SERVICE_INTERVAL_MS`
(app-t309), each wait up to a tenth shorter so pods started together drift apart. An instance not
heard from for two or three intervals has stopped; the area sends no message when it stops.

- `hub` lists the registered areas with `isAttached` (a transport carries it) and their channels with
  `isOn` (app-t323). A channel the manifest of a package names (kind `hub-area`) and that is not there,
  or not on, is not used by this service.
- `instance` is `{pod}:{pid}`, so two processes of one host differ; the part before the `:` is the
  pod as the other messages of the hub name it. A container restarted in the same pod may get the
  same `instance`; its `startedAt` is new.
- The codes are never guessed from the name of the service: when one of the first three settings is
  missing, a warning at start names it, nothing is announced and the service starts (app-t308).
- While the hub is down the service runs on; when it is back one announcement goes up, not one per
  interval missed (app-t310).
- The receiver opens it with `hubSigning.openReport('service.declared', data)` (app-t311).
