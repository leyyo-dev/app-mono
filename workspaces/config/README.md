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
🟩 secrets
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

`apply` never throws for the data: each section's end (a `ConfigChangeOutcome`, the literal
`leyyo.config.ConfigChangeOutcome`: `applied`, `unchanged`, `refused`, `rolled-back`) is in the results and logged with who changed what and why (secrets masked; app-t54, app-t55). Nothing is kept: who wants a history of the changes collects the log lines or the results the hub reports.

## Start and files

- `configChanges.useRemote(source)` / `settingsChanges.useRemote(source)`: remote sources (a config
  server, Vault, a settings server), loaded at the bootstrap stage; these are start values, so
  every field takes them. All or nothing: a source or a value that fails stops the start. With
  `isPerSection` a value that does not fit leaves out only its section, which keeps the layers
  below: the start goes on, the refusal is logged at `warn` and told to `onSourceReport`
  (`@leyyo/app-config-client` does it so; app-t314).
- At start every `@OnConfigChange` is checked; while running the settings files are watched and
  their changed fields applied like a change by `file`.
- `configChanges.schema()`: the sections with their sealed, secret and open fields, and of each
  field its `type` (`leyyo.core.Integer`), its `limits` as keywords of JSON Schema
  (`{ type: 'integer', minimum: 1, maximum: 9 }`, `{ enum: ['fast', 'safe'] }`) and its `default` in
  code, so a config server checks a value before it sends it. The default of a secret is never in it,
  nor an object or a URL with a user and a password. A `validate` function cannot be described: the
  pod has the last word (app-t313). The config area
  of `@leyyo/app-hub` (`hubAreas.config(configChanges, settingsChanges)`) declares it, so the config
  server never offers what cannot change (app-t61, app-t77).

## Secret stores

`secretSources.use({ store, secrets })` adds a secret store as a source of the secret fields,
next to the environment and the files. `secrets` names a secret per field, by its environment key;
`name#field` takes a field of a secret that is a JSON object:

```ts
import { secretSources } from '@leyyo/app-config';
import { AwsSecretStore, SecretsManagerClient } from '@leyyo/app-config-aws';

secretSources.use({
  store: new AwsSecretStore({ client: new SecretsManagerClient({ region: 'eu-west-1' }) }),
  secrets: {
    SQL_POSTGRES_USER: 'prod/shop-db#user',
    SQL_POSTGRES_PASSWORD: 'prod/shop-db#password',
    SQL_POSTGRES_REPORTS_PASSWORD: 'prod/reports-db#password', // the connection named `reports`
    HUB_REPORT_KEY: 'prod/hub-report-key',
  },
});
```

- **By environment key** (`SQL_POSTGRES_PASSWORD: 'name#field'`): any field of any `@Config`
  section, those of leyyo's drivers and of the hub included, also `@Sealed` ones, on-demand
  sections and named connections. Nothing has to be set in the environment for it: a section that
  misses only keys a store fills waits for the store, while every other missing key still fails
  the first load. A field that is no secret (the user) is filled only beside a secret one of its
  section from the same secret, so user and password always belong together. An `@Alias`
  (`PGUSER`) is no key to bind.
- **By section path and `@ConfigKey`**, for the secret fields of an own section with a path:
  `{ 'shop.db': { password: 'prod/shop-db#password' } }`. Both forms may stand in one call.

| Store                       | Package                     | Class               | Version that tells a rotation |
| --------------------------- | --------------------------- | ------------------- | ----------------------------- |
| AWS Secrets Manager         | `@leyyo/app-config-aws`     | `AwsSecretStore`    | `VersionId`                   |
| GCP Secret Manager          | `@leyyo/app-config-gcp`     | `GoogleSecretStore` | the name of the version read  |
| Azure Key Vault             | `@leyyo/app-config-azure`   | `AzureSecretStore`  | the version id                |
| HashiCorp Vault and OpenBao | `@leyyo/app-config-vault`   | `VaultSecretStore`  | the KV version number         |
| memory, for tests           | `@leyyo/app-config/testing` | `SecretStoreMemory` | raised by every `set`         |

Any other store implements `SecretStore` (`name`, `read(secret)` giving `{ value, version? }`);
without a version, a digest of the value is compared.

- **Fields.** A `#field` is a text of the JSON object. A number or a boolean is taken as its
  text (decided by the user, 2026-12-23): `"port": 5432` of an AWS RDS secret gives `5432`,
  `true` gives `true`, in every store, and the field of the config converts it as it does a
  value of the environment. The text is what JavaScript writes for the number it read
  (`String(n)`): `1.50` gives `1.5`, and a whole number beyond 2^53 has lost its last digits by
  then (`9007199254740993` gives `9007199254740992`), so an id that long is stored as a text in
  the secret. A field that is `null`, an object or an array, a missing field, a secret that is
  no JSON object and a number beyond the doubles (`1e400`) are a `SecretFormatError`
  (app-t282).
- **Time limit.** The stores of the three clouds end a read as a whole at their `timeoutMs`
  (10 s by default, the tries of the SDK included) with `SecretTimeoutError` as the cause of the
  `SecretReadError`, and cancel the call; `SecretReadLimit` does it, also for a store of your
  own (`new SecretReadLimit(name, timeoutMs).run(secret, (signal) => ...)`, app-t286). The Vault
  store is bound by the `timeoutMs` of its HTTP client.
- **Start.** The values load at the bootstrap stage with the remote sources, all or nothing: a
  store that fails stops the start (`SecretReadError`, 503, the store's error as its cause), and
  so does a JSON secret without the field (`SecretFormatError`). Each secret is read once, however
  many fields it fills. The values are there before any other bootstrap work, so before the first
  driver opens (app-t324). A key that is still missing after the stores were read fails the start
  with `ConfigLoadError` (app-t325). A target a store may not fill is the developer error
  `leyyo.config.secrets.not-secret`, a key of no field `leyyo.config.secrets.unknown-key`.
- **Rotation.** Every `CONFIG_SECRETS_REFRESH_MS` (5 minutes by default, `0` off) every secret is
  read again; one whose version changed is applied with `configChanges.apply(..., { isRotation:
true })`, the store's name as the actor and `rotation` as the reason, so its listeners run and a
  failing one rolls it back. `secretSources.refresh()` does it at once (for a rotation event). A
  secret that cannot be read keeps its value and logs `secret refresh failed`; a rotation refused
  or rolled back is tried again at the next refresh.
- **Rotation of a sealed field.** The user and the password of leyyo's connections are `@Sealed`:
  they keep the values of the start, both of them, and the rotation is logged once (`a rotated
secret is taken at the next start`, with the keys). Rotate between two users, so the old one stays
  valid until every pod was restarted. A key without `@Sealed` (`HUB_REPORT_KEY`) changes while
  running (app-t328).
- **Never shown.** The sources keep only versions (or digests), never values. The
  log lines of a rotation mask them, `configChanges.schema()` (and so the hub) has none, and the
  errors carry the store and the secret's name only: the parse error of a JSON secret is dropped,
  since it quotes the text.
- A store name and a field are given by one source only (`leyyo.config.secrets.duplicate`); two
  stores of one cloud take their own names (`new AwsSecretStore({ client, name: 'aws-eu' })`).
- An isolated worker reads no store; the main thread forwards its changes.

Tests use `SecretStoreMemory` (app-t234 – app-t242, app-t282, app-t324 – app-t329):

```ts
import { SecretStoreMemory } from '@leyyo/app-config/testing';

const store = new SecretStoreMemory().set('prod/db', { password: 'p-1' });
secretSources.use({ store, secrets: { SQL_POSTGRES_PASSWORD: 'prod/db#password' } });
store.set('prod/db', { password: 'p-2' }); // a rotation: the version goes up
await secretSources.refresh();
```
