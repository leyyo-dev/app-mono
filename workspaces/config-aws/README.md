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

 ░██████ ░██    ░██    ░██ ░███████
      ░██░██    ░██    ░██░██
 ░███████ ░██  ░████  ░██  ░███████
░██   ░██  ░██░██ ░██░██         ░██
 ░█████░██  ░███   ░███    ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 app
🟩 config
🟩 secrets
🟩 aws
🟩 secrets-manager
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental — may change in any version until it is tried against the real store.

# @leyyo/app-config-aws

AWS Secrets Manager as a source of the secret fields of config.

```bash
npm install @leyyo/core @leyyo/app-config @leyyo/app-config-aws
```

The SDK (`@aws-sdk/client-secrets-manager`) comes with this package; take its client from here,
so the process holds one copy.

```ts
import { secretSources } from '@leyyo/app-config';
import { AwsSecretStore, SecretsManagerClient } from '@leyyo/app-config-aws';

secretSources.use({
  store: new AwsSecretStore({ client: new SecretsManagerClient({ region: 'eu-west-1' }) }),
  secrets: { 'shop.db': { user: 'prod/shop-db#username', password: 'prod/shop-db#password' } },
});
```

The store fills the secret fields named in `secrets` at the start and gives a new version to its
field while running, as a rotation; logs, errors, the audit and `configChanges.schema()` never
show a value. See "Secret stores" in the README of `@leyyo/app-config` for the start, the
rotations and `CONFIG_SECRETS_REFRESH_MS`.

| Option         | Default               | What it is                                                                  |
| -------------- | --------------------- | --------------------------------------------------------------------------- |
| `client`       | (required)            | the SDK client, with the region and credentials of the application          |
| `name`         | `aws-secrets-manager` | the name among the sources: the actor of rotations, the layer in the report |
| `versionStage` | `AWSCURRENT`          | the staging label read                                                      |

- A secret is named by its name or ARN; its `SecretString` is read, else `SecretBinary` as UTF-8.
  An answer with neither is a `SecretReadError`.
- `VersionId` tells a rotation; the rotation Lambda of Secrets Manager moves `AWSCURRENT` to the new
  version, and the next refresh applies it.
- The role needs `secretsmanager:GetSecretValue` on the secrets (and `kms:Decrypt` for a customer
  managed key).

## What the store answers

The store throws what the SDK throws; `secretSources` wraps it in a `SecretReadError` (503) with it
as the cause, so the logs tell the cases apart. The start fails with it and takes no value; at a
refresh the field keeps its value and the failure is logged (`warn`). No error carries a
credential or a value.

| On the service                                                | The cause (the error of the SDK)                                     |
| ------------------------------------------------------------- | -------------------------------------------------------------------- |
| a secret that is not there                                    | `ResourceNotFoundException`                                          |
| no version with the staging label (`versionStage`)            | `ResourceNotFoundException`                                          |
| a secret marked for deletion (`DeleteSecret`, until restored) | `InvalidRequestException`                                            |
| a caller without `secretsmanager:GetSecretValue`              | `SecretsManagerServiceException` named `AccessDeniedException`       |
| an access key the account does not know                       | `SecretsManagerServiceException` named `UnrecognizedClientException` |
| the endpoint cannot be reached                                | the error of Node (`ECONNREFUSED`, ...), after the client's attempts |

The client tries a failed connection three times by default (`maxAttempts`); give it a
`requestHandler` with `connectionTimeout` and `requestTimeout` so an endpoint that never answers
does not hold the start.

Not tried against a real account yet (acc, app-13): these answers are what the API reference of
Secrets Manager (`GetSecretValue`, its errors) and the error classes of the SDK say, not what a
run showed. The tests run the real SDK client (`@aws-sdk/client-secrets-manager` 3.1193) on a
Secrets Manager in memory behind its `requestHandler`, which answers over the AWS JSON 1.1
protocol, so the SDK makes the errors itself (app-t243, app-t276); the unreachable endpoint is a
closed port of the machine (app-t277).
