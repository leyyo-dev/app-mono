import { createHash, timingSafeEqual } from 'node:crypto';
import { CommonConfig, config, deployment } from '@leyyo/core';
import { InfraConfig } from '../config/infra.config.ts';

/** What a check of the metrics endpoint sees of the call. */
export interface MetricsAccessRequest {
  /** The headers of the call, by lowercase name. */
  readonly headers: Readonly<Record<string, string | undefined>>;
}

/**
 * The answer of a check: allowed, or refused with the challenge of `WWW-Authenticate`
 * (`Bearer`, `ApiKey`, `Basic realm="metrics"`).
 */
export type MetricsAccessAnswer =
  { readonly isAllowed: true } | { readonly isAllowed: false; readonly challenge: string };

/** Decides whether a call may read the metrics; may be async (a key looked up elsewhere). */
export type MetricsAccessCheck = (
  request: MetricsAccessRequest,
) => MetricsAccessAnswer | Promise<MetricsAccessAnswer>;

/**
 * Who may read `/infra/metrics`. The default check is the bearer token of `INFRA_METRICS_TOKEN`
 * (`Authorization: Bearer <token>`). Without a token it fails closed: every call is refused, except
 * on a developer machine (`IS_LOCAL=true`) or in `DEPLOY_ENV=development`, where every call may
 * read. `use(check)` puts another check in its place, e.g. an API key scheme:
 *
 * ```ts
 * metricsAccess.use(async ({ headers }) =>
 *   (await apiKeys.isValid(headers['api-key'])) ? { isAllowed: true } : { isAllowed: false, challenge: 'ApiKey' },
 * );
 * ```
 */
export interface MetricsAccess {
  /** Puts `check` in the place of the current one (the token check by default). */
  use(check: MetricsAccessCheck): void;
  /** The answer for a call, by the check in use. */
  check(request: MetricsAccessRequest): Promise<MetricsAccessAnswer>;
  /** Goes back to the token check. Only for tests. */
  $testReset(): void;
}

class MetricsAccessImpl implements MetricsAccess {
  private _check: MetricsAccessCheck | undefined;

  use(check: MetricsAccessCheck): void {
    this._check = check;
  }

  async check(request: MetricsAccessRequest): Promise<MetricsAccessAnswer> {
    return (this._check ?? ((r) => this._token(r)))(request);
  }

  $testReset(): void {
    this._check = undefined;
  }

  /**
   * The default: the bearer token of `INFRA_METRICS_TOKEN`. Without one only a developer machine
   * (`IS_LOCAL`) or a stated development environment (`deployment.environment`) is open; any other
   * deploy, and one that states no environment, refuses every call.
   */
  private _token(request: MetricsAccessRequest): MetricsAccessAnswer {
    const token = config.get(InfraConfig).metricsToken;
    if (token === undefined) {
      return config.get(CommonConfig).isLocal || deployment.environment === 'development'
        ? { isAllowed: true }
        : { isAllowed: false, challenge: 'Bearer' };
    }
    const given = /^Bearer\s+(.+)$/i.exec(request.headers['authorization'] ?? '')?.[1];
    // Hashing both sides gives equal lengths, so the comparison takes constant time.
    return given !== undefined && timingSafeEqual(this._hash(given), this._hash(token))
      ? { isAllowed: true }
      : { isAllowed: false, challenge: 'Bearer' };
  }

  private _hash(value: string): Buffer {
    return createHash('sha256').update(value).digest();
  }
}

/** Who may read the metrics endpoint. */
export const metricsAccess: MetricsAccess = new MetricsAccessImpl();
