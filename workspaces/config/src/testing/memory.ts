import type { SecretStore, SecretValue } from '../secret-sources.ts';
import { SecretReadError } from '../secret-read.error.ts';

/**
 * A secret store in memory, for tests: `set` stores a secret and raises its version, as a
 * rotation does; `isDown` fails every read, as a store that cannot be reached.
 */
export class SecretStoreMemory implements SecretStore {
  /** Fails every read while it is `true`. */
  isDown = false;
  /** The secrets it was asked for, in order. */
  readonly asked: string[] = [];
  private readonly _secrets = new Map<string, { value: string; version: number }>();

  /** @param name The name of the store; `memory` by default. */
  constructor(readonly name = 'memory') {}

  /** Stores a secret, a text or an object kept as JSON, and raises its version. */
  set(secret: string, value: string | Readonly<Record<string, unknown>>): this {
    const version = (this._secrets.get(secret)?.version ?? 0) + 1;
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    this._secrets.set(secret, { value: text, version });
    return this;
  }

  /**
   *
   */
  read(secret: string): Promise<SecretValue> {
    this.asked.push(secret);
    const stored = this._secrets.get(secret);
    if (this.isDown || stored === undefined) {
      return Promise.reject(new SecretReadError({ store: this.name, secretName: secret }));
    }
    return Promise.resolve({ value: stored.value, version: String(stored.version) });
  }
}
