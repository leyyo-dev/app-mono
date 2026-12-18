import type { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { SecretReadError, type SecretStore, type SecretValue } from '@leyyo/app-config';

/** Options of `new GoogleSecretStore(...)`. */
export interface GoogleSecretStoreOptions {
  /** The client of the application, with its credentials (`new SecretManagerServiceClient()`). */
  readonly client: Pick<SecretManagerServiceClient, 'accessSecretVersion'>;
  /** The project of the secrets named without one (`db-password`). */
  readonly project: string;
  /** The name of the store among the sources; `gcp-secret-manager` by default. */
  readonly name?: string;
}

/**
 * GCP Secret Manager as a secret store of `secretSources`: a secret by its id in the project
 * (`db-password`, its `latest` version) or by its full name (`projects/p/secrets/s`, with
 * `/versions/3` to pin one); the name of the version read tells a rotation.
 */
export class GoogleSecretStore implements SecretStore {
  readonly name: string;

  constructor(private readonly _options: GoogleSecretStoreOptions) {
    this.name = _options.name ?? 'gcp-secret-manager';
  }

  /**
   *
   */
  async read(secret: string): Promise<SecretValue> {
    const [answer] = await this._options.client.accessSecretVersion({ name: this._pathOf(secret) });
    const data = answer.payload?.data;
    const value =
      typeof data === 'string'
        ? data
        : data === null || data === undefined
          ? undefined
          : new TextDecoder().decode(data);
    if (value === undefined) {
      throw new SecretReadError({ store: this.name, secret });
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
