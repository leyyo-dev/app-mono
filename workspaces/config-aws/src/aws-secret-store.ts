import { GetSecretValueCommand, type SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import {
  SecretReadError,
  SecretReadLimit,
  type SecretStore,
  type SecretValue,
} from '@leyyo/app-config';

/** Options of `new AwsSecretStore(...)`. */
export interface AwsSecretStoreOptions {
  /** The client of the application, with its region and credentials (`new SecretsManagerClient()`). */
  readonly client: Pick<SecretsManagerClient, 'send'>;
  /** The name of the store among the sources; `aws-secrets-manager` by default. */
  readonly name?: string;
  /** The staging label read; `AWSCURRENT` (the store's default) when not given. */
  readonly versionStage?: string;
  /**
   * The time a read may take as a whole, in milliseconds, the attempts of the client included;
   * 10000 by default, `0` for no limit of the store. The client has no limit of its own unless
   * its `requestHandler` sets `connectionTimeout` and `requestTimeout`: an endpoint that takes
   * the connection and never answers would hold the start for good.
   */
  readonly timeoutMs?: number;
}

/**
 * AWS Secrets Manager as a secret store of `secretSources`: a secret by its name or ARN, its
 * `SecretString` (or `SecretBinary` as UTF-8 text); its `VersionId` tells a rotation.
 */
export class AwsSecretStore implements SecretStore {
  readonly name: string;
  private readonly _limit: SecretReadLimit;

  /** @throws {DeveloperError} `leyyo.config.secrets.invalid-timeout` for a wrong `timeoutMs`. */
  constructor(private readonly _options: AwsSecretStoreOptions) {
    this.name = _options.name ?? 'aws-secrets-manager';
    this._limit = new SecretReadLimit(this.name, _options.timeoutMs);
  }

  /**
   * @throws {SecretReadError} for an answer with neither `SecretString` nor `SecretBinary`. What
   * the SDK throws is thrown as it is: `ResourceNotFoundException` for a secret or a staging label
   * that is not there, `InvalidRequestException` for a secret marked for deletion, an
   * `AccessDeniedException` by name for a refused caller, the error of Node (`ECONNREFUSED`, ...)
   * after the attempts of the client for an endpoint that cannot be reached.
   * @throws {SecretTimeoutError} when the read took longer than `timeoutMs`; its call is aborted.
   */
  async read(secret: string): Promise<SecretValue> {
    const stage = this._options.versionStage;
    const command = new GetSecretValueCommand({
      SecretId: secret,
      ...(stage === undefined ? {} : { VersionStage: stage }),
    });
    const answer = await this._limit.run(secret, (signal) =>
      signal === undefined
        ? this._options.client.send(command)
        : this._options.client.send(command, { abortSignal: signal }),
    );
    const value =
      answer.SecretString ??
      (answer.SecretBinary === undefined
        ? undefined
        : new TextDecoder().decode(answer.SecretBinary));
    if (value === undefined) {
      throw new SecretReadError({ store: this.name, secretName: secret });
    }
    return answer.VersionId === undefined ? { value } : { value, version: answer.VersionId };
  }
}
