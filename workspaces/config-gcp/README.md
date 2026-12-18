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

 ░████████ ░███████ ░████████
░██    ░██░██    ░██░██    ░██
░██    ░██░██       ░██    ░██
░██   ░███░██    ░██░███   ░██
 ░█████░██ ░███████ ░██░█████
       ░██          ░██
 ░███████           ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 app
🟩 config
🟩 secrets
🟩 gcp
🟩 secret-manager
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental — may change in any version until it is tried against the real store.

# @leyyo/app-config-gcp

GCP Secret Manager as a source of the secret fields of config.

```bash
npm install @leyyo/core @leyyo/app-config @leyyo/app-config-gcp
```

The SDK (`@google-cloud/secret-manager`) comes with this package; take its client from here, so
the process holds one copy.

```ts
import { secretSources } from '@leyyo/app-config';
import { GoogleSecretStore, SecretManagerServiceClient } from '@leyyo/app-config-gcp';

secretSources.use({
  store: new GoogleSecretStore({ client: new SecretManagerServiceClient(), project: 'shop-prod' }),
  secrets: { 'shop.db': { password: 'shop-db-password' } },
});
```

The store fills the secret fields named in `secrets` at the start and gives a new version to its
field while running, as a rotation; logs, errors, the audit and `configChanges.schema()` never
show a value. See "Secret stores" in the README of `@leyyo/app-config` for the start, the
rotations and `CONFIG_SECRETS_REFRESH_MS`.

| Option    | Default              | What it is                                                                  |
| --------- | -------------------- | --------------------------------------------------------------------------- |
| `client`  | (required)           | the SDK client, with the credentials of the application                     |
| `project` | (required)           | the project of secrets named by their id                                    |
| `name`    | `gcp-secret-manager` | the name among the sources: the actor of rotations, the layer in the report |

- A secret is named by its id (`shop-db-password`, its `latest` version in `project`) or by its
  full name (`projects/p/secrets/s`, `/versions/3` pins a version). Its payload is read as UTF-8.
- The name of the version read (`.../versions/7`) tells a rotation: adding a version rotates it.
- The service account needs `roles/secretmanager.secretAccessor` on the secrets.

Not tried against a real account yet (acc); the tests use a fake client (app-t244).
