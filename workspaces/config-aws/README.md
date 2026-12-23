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
| `timeoutMs`    | 10000                 | the time a read may take as a whole, the SDK's attempts included; `0`: none |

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
| the endpoint takes the connection and never answers           | `SecretTimeoutError` of `@leyyo/app-config`, after `timeoutMs`       |

**The time limit.** The client tries a failed connection three times by default (`maxAttempts`)
and has no time limit of its own: in its default mode (`defaultsMode: 'legacy'`) the handler sets
neither a connection nor a request timeout, so an endpoint that takes the connection and never
answers would hold the start for good. The store therefore ends a read as a whole (every attempt
and wait) at `timeoutMs`, 10 s by default (decided by the user, 2026-12-23; the same default in
the three cloud stores), with `SecretTimeoutError` (504) as the cause of the `SecretReadError`,
and aborts the call (`abortSignal`), so the SDK gives its connection up (app-t284). The client's
own limits still apply within it: a `requestHandler` with `connectionTimeout`, or with
`requestTimeout` and `throwOnRequestTimeout: true` (without it the SDK only logs a warning when
`requestTimeout` passes and waits on), ends an attempt sooner with the SDK's `TimeoutError`.
`timeoutMs: 0` sets no limit of the store. A value that is no whole number from 0 is the
developer error `leyyo.config.secrets.invalid-timeout`.

Not tried against a real account yet (acc, app-13): these answers are what the API reference of
Secrets Manager (`GetSecretValue`, its errors) and the error classes of the SDK say, not what a
run showed. The tests run the real SDK client (`@aws-sdk/client-secrets-manager` 3.1193) on a
Secrets Manager in memory behind its `requestHandler`, which answers over the AWS JSON 1.1
protocol, so the SDK makes the errors itself (app-t243, app-t276); the unreachable endpoint is a
closed port of the machine (app-t277), the one that never answers a TCP server of the test, both
with the SDK's own network stack (app-t284).
