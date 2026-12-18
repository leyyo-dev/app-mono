import type { SecretClient } from '@azure/keyvault-secrets';
import { SecretReadError, type SecretStore, type SecretValue } from '@leyyo/app-config';

/** Options of `new AzureSecretStore(...)`. */
export interface AzureSecretStoreOptions {
  /**
   * The client of the application, with the vault's address and a credential
   * (`new SecretClient(url, new DefaultAzureCredential())`).
   */
  readonly client: Pick<SecretClient, 'getSecret'>;
  /** The name of the store among the sources; `azure-key-vault` by default. */
  readonly name?: string;
}

/**
 * Azure Key Vault as a secret store of `secretSources`: a secret by its name, its latest version
 * (`name/version` pins one); the version id tells a rotation.
 */
export class AzureSecretStore implements SecretStore {
  readonly name: string;

  constructor(private readonly _options: AzureSecretStoreOptions) {
    this.name = _options.name ?? 'azure-key-vault';
  }

  /**
   *
   */
  async read(secret: string): Promise<SecretValue> {
    const at = secret.indexOf('/');
    const answer =
      at < 0
        ? await this._options.client.getSecret(secret)
        : await this._options.client.getSecret(secret.slice(0, at), {
            version: secret.slice(at + 1),
          });
    if (answer.value === undefined) {
      throw new SecretReadError({ store: this.name, secret });
    }
    const version = answer.properties.version;
    return version === undefined ? { value: answer.value } : { value: answer.value, version };
  }
}
