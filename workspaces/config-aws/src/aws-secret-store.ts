import { GetSecretValueCommand, type SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SecretReadError, type SecretStore, type SecretValue } from '@leyyo/app-config';

/** Options of `new AwsSecretStore(...)`. */
export interface AwsSecretStoreOptions {
  /** The client of the application, with its region and credentials (`new SecretsManagerClient()`). */
  readonly client: Pick<SecretsManagerClient, 'send'>;
  /** The name of the store among the sources; `aws-secrets-manager` by default. */
  readonly name?: string;
  /** The staging label read; `AWSCURRENT` (the store's default) when not given. */
  readonly versionStage?: string;
}

/**
 * AWS Secrets Manager as a secret store of `secretSources`: a secret by its name or ARN, its
 * `SecretString` (or `SecretBinary` as UTF-8 text); its `VersionId` tells a rotation.
 */
export class AwsSecretStore implements SecretStore {
  readonly name: string;

  constructor(private readonly _options: AwsSecretStoreOptions) {
    this.name = _options.name ?? 'aws-secrets-manager';
  }

  /**
   *
   */
  async read(secret: string): Promise<SecretValue> {
    const stage = this._options.versionStage;
    const answer = await this._options.client.send(
      new GetSecretValueCommand({
        SecretId: secret,
        ...(stage === undefined ? {} : { VersionStage: stage }),
      }),
    );
    const value =
      answer.SecretString ??
      (answer.SecretBinary === undefined
        ? undefined
        : new TextDecoder().decode(answer.SecretBinary));
    if (value === undefined) {
      throw new SecretReadError({ store: this.name, secret });
    }
    return answer.VersionId === undefined ? { value } : { value, version: answer.VersionId };
  }
}
