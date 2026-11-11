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

The hub areas beyond leyyo/core: the errors the central application watches (`errorHub`,
`errors.watch-changed`, `errors.raised`; `docs/hooks.md` of leyyo/common-mono, section 6.8).
Moved out of leyyo/core (2026-11-11); the core keeps the hub contract and `setErrorWatcher`.

```bash
npm install @leyyo/core @leyyo/app-hub
```

Importing the package registers its areas on the hub.

| Variable                             | Default |                                                         |
| ------------------------------------ | ------- | ------------------------------------------------------- |
| `ERRORS_WATCH_SHOULD_FETCH_ON_START` | `true`  | with a hub, take the watched errors when the pod starts |
