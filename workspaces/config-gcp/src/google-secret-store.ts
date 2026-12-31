import type { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import {
  SecretReadError,
  SecretReadLimit,
  type SecretStore,
  type SecretValue,
} from '@leyyo/app-config';

/** Options of `new GoogleSecretStore(...)`. */
export interface GoogleSecretStoreOptions {
  /** The client of the application, with its credentials (`new SecretManagerServiceClient()`). */
  readonly client: Pick<SecretManagerServiceClient, 'accessSecretVersion'>;
  /** The project of the secrets named without one (`db-password`). */
  readonly project: string;
  /** The name of the store among the sources; `gcp-secret-manager` by default. */
  readonly name?: string;
  /**
   * The time a read may take as a whole, in milliseconds, the retries of the client included;
   * 10000 by default, `0` for no limit of the store. The client retries a service that cannot be
   * reached for 60 s by default and would hold the start that long. The call settings of the
   * client (`clientConfig`: `timeout_millis`, the retry parameters) are not replaced: they rule
   * within the limit, and with `0` alone.
   */
  readonly timeoutMs?: number;
}

/**
 * GCP Secret Manager as a secret store of `secretSources`: a secret by its id in the project
 * (`db-password`, its `latest` version) or by its full name (`projects/p/secrets/s`, with
 * `/versions/3` to pin one); the name of the version read tells a rotation.
 */
export class GoogleSecretStore implements SecretStore {
  readonly name: string;
  private readonly _limit: SecretReadLimit;

  /** @throws {DeveloperError} `leyyo.config.secrets.invalid-timeout` for a wrong `timeoutMs`. */
  constructor(private readonly _options: GoogleSecretStoreOptions) {
    this.name = _options.name ?? 'gcp-secret-manager';
    this._limit = new SecretReadLimit(this.name, _options.timeoutMs);
  }

  /**
   * @throws {SecretReadError} for an answer without a payload. What the SDK throws is thrown as it
   * is, told by its gRPC `code`: `NOT_FOUND` (5) for a secret or a version that is not there,
   * `FAILED_PRECONDITION` (9) for a disabled or a destroyed version, `PERMISSION_DENIED` (7) for a
   * refused account, `DEADLINE_EXCEEDED` (4) after the retries of the client for a service that
   * cannot be reached, when the time limit of the client's call is shorter than `timeoutMs`.
   * @throws {SecretTimeoutError} when the read took longer than `timeoutMs` (the client's own
   * limit is 60 s by default); its call is cancelled.
   */
  async read(secret: string): Promise<SecretValue> {
    const request = { name: this._pathOf(secret) };
    const [answer] = await this._limit.run(secret, (signal) =>
      signal === undefined
        ? this._options.client.accessSecretVersion(request)
        : this._options.client.accessSecretVersion(request, { signal }),
    );
    const data = answer.payload?.data;
    const value =
      typeof data === 'string'
        ? data
        : data === null || data === undefined
          ? undefined
          : new TextDecoder().decode(data);
    if (value === undefined) {
      throw new SecretReadError({ store: this.name, secretName: secret });
    }
    const version = answer.name;
    return typeof version === 'string' && version !== '' ? { value, version } : { value };
  }

  /** The resource name of the version to read. */
  private _pathOf(secret: string): string {
    if (!secret.startsWith('projects/')) {
      return `projects/${this._options.project}/secrets/${secret}/versions/latest`;
    }
    return secret.includes('/versions/') ? secret : `${secret}/versions/latest`;
  }
}
