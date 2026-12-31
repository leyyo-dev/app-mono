import { DeveloperError } from '@leyyo/core';
import { SecretTimeoutError } from './secret-timeout.error.ts';

/**
 * The time a read of a secret may take by default, the tries of the store's client included: the
 * `timeoutMs` of the cloud stores (`AwsSecretStore`, `AzureSecretStore`, `GoogleSecretStore`).
 */
export const DEFAULT_SECRET_READ_TIMEOUT_MS = 10_000;

/** The longest delay a timer of Node waits. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The time limit of a secret store's reads, for the stores whose client has none of its own: a
 * read as a whole (every try and wait of the client) ends at `timeoutMs` with
 * `SecretTimeoutError`, and the signal handed to the read is aborted so the client cancels its
 * call. A client that ends sooner by its own settings keeps its own error. `0` sets no limit and
 * hands over no signal: the client's settings alone bound the read.
 */
export class SecretReadLimit {
  /** The limit in milliseconds; `0` for none. */
  readonly timeoutMs: number;

  /**
   * The limit of a store.
   * @param _store The name of the store, for the error.
   * @param timeoutMs The limit; `DEFAULT_SECRET_READ_TIMEOUT_MS` when not given.
   * @throws {DeveloperError} `leyyo.config.secrets.invalid-timeout` for a value that is not a
   * whole number from 0 to 2147483647.
   */
  constructor(
    private readonly _store: string,
    timeoutMs: number | undefined,
  ) {
    const ms = timeoutMs ?? DEFAULT_SECRET_READ_TIMEOUT_MS;
    if (!Number.isInteger(ms) || ms < 0 || ms > MAX_TIMER_MS) {
      throw new DeveloperError(
        'leyyo.config.secrets.invalid-timeout',
        `The timeoutMs ${String(ms)} of the secret store ${_store} must be a whole number of milliseconds from 0`,
        {
          store: _store,
          timeoutMs: ms,
          hint: 'It bounds a whole read of a secret, the tries of the client included, so a store that does not answer cannot hold the start; 0 sets no limit and leaves the read to the settings of the client.',
          fix: `Pass milliseconds, e.g. timeoutMs: 5000, leave it out for ${String(DEFAULT_SECRET_READ_TIMEOUT_MS)}, or pass 0 when the client has its own limits.`,
        },
      );
    }
    this.timeoutMs = ms;
  }

  /**
   * Runs a read within the limit.
   * @param secret The name of the secret, for the error.
   * @param read The read; it passes the signal to its client, which cancels the call when the
   * limit is reached (`undefined` without a limit).
   * @throws {SecretTimeoutError} when the read did not settle in time, also when the client
   * ignores the signal.
   * @throws {unknown} what the read throws before that, as it is.
   */
  async run<T>(secret: string, read: (signal: AbortSignal | undefined) => Promise<T>): Promise<T> {
    const timeoutMs = this.timeoutMs;
    if (timeoutMs === 0) {
      return read(undefined);
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        // Rejected first: the error of the limit is the answer, not what the client throws for
        // its cancelled call.
        reject(new SecretTimeoutError({ store: this._store, secretName: secret, timeoutMs }));
        controller.abort();
      }, timeoutMs);
    });
    try {
      return await Promise.race([read(controller.signal), late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
