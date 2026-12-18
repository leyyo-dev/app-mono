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

 ░██████  ░█████████░██    ░██░██░████░███████
      ░██      ░███ ░██    ░██░███   ░██    ░██
 ░███████    ░███   ░██    ░██░██    ░█████████
░██   ░██  ░███     ░██   ░███░██    ░██
 ░█████░██░█████████ ░█████░██░██     ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 app
🟩 config
🟩 secrets
🟩 azure
🟩 key-vault
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental — may change in any version until it is tried against the real store.

# @leyyo/app-config-azure

Azure Key Vault as a source of the secret fields of config.

```bash
npm install @leyyo/core @leyyo/app-config @leyyo/app-config-azure @azure/identity
```

The SDK (`@azure/keyvault-secrets`) comes with this package; take its client from here, so the
process holds one copy. The credential comes from `@azure/identity`, installed by the application.

```ts
import { DefaultAzureCredential } from '@azure/identity';
import { secretSources } from '@leyyo/app-config';
import { AzureSecretStore, SecretClient } from '@leyyo/app-config-azure';

const client = new SecretClient('https://shop-prod.vault.azure.net', new DefaultAzureCredential());
secretSources.use({
  store: new AzureSecretStore({ client }),
  secrets: { 'shop.db': { password: 'shop-db-password' } },
});
```

The store fills the secret fields named in `secrets` at the start and gives a new version to its
field while running, as a rotation; logs, errors, the audit and `configChanges.schema()` never
show a value. See "Secret stores" in the README of `@leyyo/app-config` for the start, the
rotations and `CONFIG_SECRETS_REFRESH_MS`.

| Option   | Default           | What it is                                                                  |
| -------- | ----------------- | --------------------------------------------------------------------------- |
| `client` | (required)        | the SDK client, with the vault's address and a credential                   |
| `name`   | `azure-key-vault` | the name among the sources: the actor of rotations, the layer in the report |

- A secret is named by its name (its latest version); `name/version` pins one. A secret without a
  value is a `SecretReadError`.
- The version id tells a rotation: a new version (by hand or by the rotation policy) is applied at
  the next refresh.
- The identity needs the `Key Vault Secrets User` role (or a `get` secret permission).

Not tried against a real account yet (acc); the tests use a fake client (app-t245).
