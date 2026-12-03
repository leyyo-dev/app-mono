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

The lifecycle of leyyo/core attaches the `@OnLocalEvent` methods after the bootstrap hooks and
removes them after the drain (through `lifecycleExtensions`).
