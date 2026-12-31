import type { SecretClient } from '@azure/keyvault-secrets';
import {
  SecretReadError,
  SecretReadLimit,
  type SecretStore,
  type SecretValue,
} from '@leyyo/app-config';

/** Options of `new AzureSecretStore(...)`. */
export interface AzureSecretStoreOptions {
  /**
   * The client of the application, with the vault's address and a credential
   * (`new SecretClient(url, new DefaultAzureCredential())`).
   */
  readonly client: Pick<SecretClient, 'getSecret'>;
  /** The name of the store among the sources; `azure-key-vault` by default. */
  readonly name?: string;
  /**
   * The time a read may take as a whole, in milliseconds, the retries of the client included;
   * 10000 by default, `0` for no limit of the store. The client has no limit of its own (its
   * request timeout is off by default): a vault that takes the connection and never answers
   * would hold the start for good.
   */
  readonly timeoutMs?: number;
}

/**
 * Azure Key Vault as a secret store of `secretSources`: a secret by its name, its latest version
 * (`name/version` pins one); the version id tells a rotation.
 */
export class AzureSecretStore implements SecretStore {
  readonly name: string;
  private readonly _limit: SecretReadLimit;

  /** @throws {DeveloperError} `leyyo.config.secrets.invalid-timeout` for a wrong `timeoutMs`. */
  constructor(private readonly _options: AzureSecretStoreOptions) {
    this.name = _options.name ?? 'azure-key-vault';
    this._limit = new SecretReadLimit(this.name, _options.timeoutMs);
  }

  /**
   * @throws {SecretReadError} for an answer without a value. What the SDK throws is thrown as it
   * is, a `RestError`: 404 `SecretNotFound` for a secret or a version that is not there or was
   * deleted, 403 `Forbidden` for a disabled version or an identity without the role, the code of
   * Node (`ECONNREFUSED`, ...) after the retries of the client for a vault that cannot be reached.
   * @throws {SecretTimeoutError} when the read took longer than `timeoutMs`; its call is aborted.
   */
  async read(secret: string): Promise<SecretValue> {
    const at = secret.indexOf('/');
    const name = at < 0 ? secret : secret.slice(0, at);
    const answer = await this._limit.run(secret, (signal) =>
      this._options.client.getSecret(name, {
        ...(at < 0 ? {} : { version: secret.slice(at + 1) }),
        ...(signal === undefined ? {} : { abortSignal: signal }),
      }),
    );
    if (answer.value === undefined) {
      throw new SecretReadError({ store: this.name, secretName: secret });
    }
    const version = answer.properties.version;
    return version === undefined ? { value: answer.value } : { value: answer.value, version };
  }
}
