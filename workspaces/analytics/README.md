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

                              ░██             ░██   ░██
                              ░██             ░██
 ░██████  ░████████  ░██████  ░██░██    ░██░████████░██ ░███████  ░███████
      ░██ ░██    ░██      ░██ ░██░██    ░██   ░██   ░██░██    ░██░██
 ░███████ ░██    ░██ ░███████ ░██░██    ░██   ░██   ░██░██        ░███████
░██   ░██ ░██    ░██░██   ░██ ░██░██   ░███   ░██   ░██░██    ░██       ░██
 ░█████░██░██    ░██ ░█████░██░██ ░█████░██    ░████░██ ░███████  ░███████
                                        ░██
                                  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 app
🟩 analytics
🟩 posthog
🟩 segment
🟩 mixpanel
🟩 amplitude
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental — may change in any version until it is tried against the real services.

# @leyyo/app-analytics

Product analytics: events of `@leyyo/app-events`, chosen by name, sent in batches to PostHog,
Segment, Mixpanel or Amplitude, with the user of the call and personal data left out.

```bash
npm install @leyyo/core @leyyo/http @leyyo/app-events @leyyo/app-analytics
```

```ts
import { analytics, AnalyticsHost, PostHogSink } from '@leyyo/app-analytics';
import { HttpClient } from '@leyyo/http';

new HttpClient({ name: 'posthog', baseUrl: 'https://eu.i.posthog.com' }).attach();
analytics.use({
  sink: new PostHogSink({ client: 'posthog', apiKey: config.get(ShopConfig).posthogKey }),
  events: [ORDER_PLACED, 'shop.subscriptions.*'],
});
// AnalyticsHost goes into the container: it sends the batches and the last ones at shutdown.
```

## What is sent

- Only the events named in `events`: local events (`defineLocalEvent`) or patterns over their
  names (`*` one part, `**` any number), as `localEvents.on` takes them.
- The user is the `sub` claim of the call (`AUTH_CLAIMS`), or what `userOf(data, name)` gives. An
  event without a user is skipped (logged at `debug`): an id made up per event would count each
  event as a user.
- The properties are the event's data, or what `propertiesOf(data, name)` gives. Left out, at any
  depth:
  - fields marked `@Pii` or `@Secret`, and every field the log form of the data
    (`transform(data, 'log')`) changes or drops: masked types, `@Exclude`;
  - texts seen as personal data in the call (`knownPii`);
  - names that usually hold personal or secret data (`email`, `phone`, `address`, `password`,
    `token`, `iban`, `card`, ...; case, `_` and `-` ignored), as a plain object has no marks;
    `keep: ['card']` sends one all the same. `name` alone is sent;
  - the names of `omit` (compared the same way);
  - functions, symbols and big integers. Dates are sent as ISO texts.
- Every event has a UUID, which each service takes as its deduplication key, so a batch sent twice
  (after a time out) counts once.

**Behaviour change (2026-12-24):** the names above are left out by default (before, only those of
`omit`), and an event whose `sub` is an e-mail address or known personal data (`knownPii`) is not
sent; the first one is logged as `warn`. Give `userOf` with an id that is not personal; what
`userOf` returns is sent as it is.

## Sending

`AnalyticsHost` sends what waits every `ANALYTICS_FLUSH_MS` and, at shutdown, what is left within
`ANALYTICS_SHUTDOWN_TIMEOUT_MS`. A batch of `ANALYTICS_BATCH_SIZE` events goes at once.
`analytics.flush()` sends now and never rejects.

| Key                             | Default | What it is                                                          |
| ------------------------------- | ------- | ------------------------------------------------------------------- |
| `ANALYTICS_FLUSH_MS`            | 10000   | how often the waiting events are sent; `0` only full batches        |
| `ANALYTICS_BATCH_SIZE`          | 100     | the most events of one call to a service                            |
| `ANALYTICS_MAX_QUEUE`           | 10000   | the most events kept per sink while it is down; the oldest go first |
| `ANALYTICS_SHUTDOWN_TIMEOUT_MS` | 5000    | how long the last send at shutdown may take                         |

A sink that cannot be reached keeps its events (`analytics events not sent`, `warn`) and they go
with the next send; beyond `ANALYTICS_MAX_QUEUE` the oldest are dropped (`analytics events
dropped`). Events live only in memory: an event that must not be lost goes through a broker.

## Sinks

Each sink sends through an HTTP client of `@leyyo/http` that the application attaches with the
service's address (its region, or a self-hosted one) and, where the service asks for it, the
credentials. No SDK is installed.

| Service   | Class           | Request                                | Credentials                                   |
| --------- | --------------- | -------------------------------------- | --------------------------------------------- |
| PostHog   | `PostHogSink`   | `POST /batch/`                         | `apiKey` (the project key) in the body        |
| Segment   | `SegmentSink`   | `POST /v1/batch`, `track` calls        | the write key as the user of `basicAuth`      |
| Mixpanel  | `MixpanelSink`  | `POST /import?strict=1&project_id=...` | a service account as `basicAuth`, `projectId` |
| Amplitude | `AmplitudeSink` | `POST /batch` (Batch Event Upload)     | `apiKey` in the body                          |

Any other service implements `AnalyticsSink` (`name`, `send(events)`). A sink name is used once
(`leyyo.analytics.duplicate-sink`); two sinks of one service take their own names.

## Tests

`AnalyticsSinkMemory` of `@leyyo/app-analytics/testing` keeps the batches it took; `isDown` fails
every send. The hosted sinks are tested against fake services (app-t255 – app-t264); they have not
been tried against real accounts yet.
