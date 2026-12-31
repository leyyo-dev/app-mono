import { SecretReadError, type SecretStore, type SecretValue } from '@leyyo/app-config';
import { httpClients } from '@leyyo/http';

/** Options of `new VaultSecretStore(...)`. */
export interface VaultSecretStoreOptions {
  /**
   * The name of the HTTP client of Vault or OpenBao, attached by the application with the server's
   * address and its token (`headers: { 'X-Vault-Token': ... }`, or a `signer` that reads a renewed
   * one); the client is looked up at every read.
   */
  readonly client: string;
  /** The mount of the KV version 2 engine; `secret` by default. */
  readonly mount?: string;
  /** The name of the store among the sources; `vault` by default. */
  readonly name?: string;
}

/** The answer of `GET /v1/{mount}/data/{path}`, the part that is read. */
interface KvAnswer {
  readonly data?: {
    readonly data?: unknown;
    readonly metadata?: { readonly version?: unknown };
  };
}

/**
 * HashiCorp Vault or OpenBao as a secret store of `secretSources`, through the KV version 2 engine
 * (`GET /v1/{mount}/data/{path}`): a secret is the JSON object of its fields, so a field is named
 * with `#` (`shop/db#password`); `path?version=3` pins a version. Its version number tells a
 * rotation.
 */
export class VaultSecretStore implements SecretStore {
  readonly name: string;
  private readonly _mount: string;

  constructor(private readonly _options: VaultSecretStoreOptions) {
    this.name = _options.name ?? 'vault';
    this._mount = this._encode(_options.mount ?? 'secret');
  }

  /**
   * @throws {SecretReadError} for an answer that is not one of a KV version 2 engine; an error
   * answer of the server (404 for a secret, a version or a mount that is not there, 403 for a
   * refused token) and a server that cannot be reached are thrown as the HTTP client gives them.
   */
  async read(secret: string): Promise<SecretValue> {
    const [path = '', query] = secret.split('?', 2);
    const version = new URLSearchParams(query ?? '').get('version');
    const reply = await httpClients
      .get(this._options.client)
      .get(`/v1/${this._mount}/data/${this._encode(path)}`, {
        ...(version === null ? {} : { query: { version } }),
      });
    const body = reply.body as KvAnswer | null | undefined;
    const data = body?.data?.data;
    const number = body?.data?.metadata?.version;
    // A KV version 2 answer always has the fields and the number of the version; anything else
    // (a version 1 mount that happens to have a secret named `data/...`) is not read as one.
    if (
      typeof data !== 'object' ||
      data === null ||
      Array.isArray(data) ||
      typeof number !== 'number'
    ) {
      throw new SecretReadError({ store: this.name, secretName: secret });
    }
    return { value: JSON.stringify(data), version: String(number) };
  }

  /** A path with each segment encoded; empty segments dropped. */
  private _encode(path: string): string {
    return path
      .split('/')
      .filter((s) => s !== '')
      .map((s) => encodeURIComponent(s))
      .join('/');
  }
}
