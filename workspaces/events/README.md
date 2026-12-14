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

                                          ░██
                                          ░██
 ░███████ ░██    ░██ ░███████ ░████████░████████░███████
░██    ░██░██    ░██░██    ░██░██    ░██  ░██  ░██
░█████████ ░██  ░██ ░█████████░██    ░██  ░██   ░███████
░██         ░██░██  ░██       ░██    ░██  ░██         ░██
 ░███████    ░███    ░███████ ░██    ░██   ░████░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 app
🟩 events
🟩 local-events
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/app-events

In-process events: one part of a service tells the others that something happened, without a
broker. Moved out of leyyo/core (2026-11-11): an application that needs none loads none.

```ts
import { defineLocalEvent, localEvents, OnLocalEvent } from '@leyyo/app-events';

const CATALOG_CHANGED = defineLocalEvent<{ names: string[] }>('leyyo.i18n.catalog-changed');

@Injectable()
class TextCache {
  @OnLocalEvent(CATALOG_CHANGED)
  clear(data: { names: string[] }): void { ... }
}

await localEvents.emit(CATALOG_CHANGED, { names: ['orders'] });
```

`emit` waits for each listener at most `LOCAL_EVENT_TIMEOUT_MS` (30 s), or the `timeoutMs` it is
given (`emit(event, data, { timeoutMs: 5000 })`): a listener that takes longer is logged with a
`LocalEventTimeoutError` and left running, so a hung listener never holds the one who emits.

The lifecycle of leyyo/core attaches the `@OnLocalEvent` methods after the bootstrap hooks and
removes them after the drain (through `lifecycleExtensions`).

A listener may take a pattern over the dotted names instead of one event, as EventEmitter2
(`@nestjs/event-emitter`) allows: `*` is one part, `**` any number of parts, none too. The pattern
is checked when the listener registers (`leyyo.events.local-event.invalid-pattern`), and the
listener gets the event's name as its second argument. A failing listener of a pattern is logged
like any other; the rest still run.

```ts
localEvents.on('leyyo.i18n.*', (data, name) => { ... });

@Injectable()
class Audit {
  @OnLocalEvent('orders.**')
  record(data: unknown, name: string): void { ... }
}
```
