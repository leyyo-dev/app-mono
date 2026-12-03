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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 app
🟩 config
🟩 settings
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/app-config

Changes of config and settings while the application runs. Moved out of leyyo/core
(2026-11-11): the core only keeps who listens (`config.onChange`, `settings.onChange`,
`@OnConfigChange`) and the markers (`@Sealed`, `@Secret`); without this package, values stay as
they were loaded at the start.

```bash
npm install @leyyo/core @leyyo/app-config
```

## Who may change

A field changes while running only when someone listens to it:

```ts
@Config('shop.DbConfig', { prefix: 'DB', path: 'shop.db', validate: (v) => v['min'] <= v['max'] })
class DbConfig {
  @Field('leyyo.core.PlainText')
  @ConfigKey()
  @Sealed()
  host!: string; // never changes while running
  @Field('leyyo.core.PlainText')
  @ConfigKey()
  @Secret()
  password!: string; // only a rotation changes it
  @Field('leyyo.core.Integer')
  @ConfigKey({ validate: (v) => Number(v) <= 100 })
  poolSize = 10;
  @Field('leyyo.core.Integer')
  @ConfigKey()
  timeoutMs = 1_000;
}

config.onChange(DbConfig, 'timeoutMs'); // opens one field, read on every use; no listener needed
config.onChange(DbConfig, (changes) => pool.resize(changes['poolSize']?.next)); // opens every field but sealed and secret ones

@Injectable()
class Pool {
  @OnConfigChange(DbConfig, 'poolSize')
  resize(next: number, previous: number): void { ... }
}
```

Listening to a sealed or secret field is a developer error at the start. A listener may be added to a
section defined by someone else (a driver's config); nothing else of it changes.

## Applying a change

```ts
import { configChanges, settingsChanges } from '@leyyo/app-config';

const results = await configChanges.apply(
  { 'shop.db': { poolSize: 20 } },
  { actor: 'ops', reason: 'load' },
);
await configChanges.apply({ 'shop.db': { password: 'new' } }, { actor: 'vault', isRotation: true });
await settingsChanges.apply(
  { 'leyyo.entity.WorkerSettings': { batchSize: 200 } },
  { actor: 'ops' },
);
```

For each section, one change at a time (a newer one waits):

1. Sealed and secret keys are dropped silently (secrets stay in a rotation), and so are fields
   nobody listens to. An unknown section or key refuses the section's change.
2. The whole section is checked: types, rules, `validate` of `@ConfigKey` and of `@Config`. A value
   that does not fit refuses the whole change (`ConfigChangeRefusedError`, 422); the old values
   stay.
3. The field listeners run, then the section's, once, with every changed field
   (`{ poolSize: { previous: 10, next: 20 } }`); async listeners are awaited.
4. A failing listener puts the section back and tells the listeners that had run
   (`ConfigChangeRolledBackError`). So does a listener that takes longer than
   `CONFIG_CHANGES_HANDLER_TIMEOUT_MS` (30 s by default; its cause is a
   `ConfigChangeTimeoutError`): it is given up, not stopped, and the next change of the section
   goes on.

`apply` never throws for the data: each section's end (a `ChangeOutcome`, the literal
`leyyo.config.ChangeOutcome`: `applied`, `unchanged`, `refused`, `rolled-back`) is in the results, logged and kept in `audit` (secrets masked; the newest `CHANGE_AUDIT_LIMIT`, 1000, entries; app-t54, app-t55).

## Start and files

- `configChanges.useRemote(source)` / `settingsChanges.useRemote(source)`: remote sources (a config
  server, Vault, a settings server), loaded at the bootstrap stage; these are start values, so
  every field takes them.
- At start every `@OnConfigChange` is checked; while running the settings files are watched and
  their changed fields applied like a change by `file`.
- `configChanges.schema()`: the sections with their sealed, secret and open fields. The config area
  of `@leyyo/app-hub` (`hubAreas.config(configChanges, settingsChanges)`) declares it, so the config
  server never offers what cannot change (app-t61, app-t77).
