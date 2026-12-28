import { performance } from 'node:perf_hooks';
import {
  config,
  DeveloperError,
  logger,
  testResets,
  timeLimits,
  type Connection,
} from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { InfraConfig } from '../config/infra.config.ts';
import { ComponentStatusItems, type ComponentStatus } from './component-status.ts';
import { HealthCheckTimeoutError } from './health-check-timeout.error.ts';
import type { HealthStatus } from './health-status.ts';
import { FQN } from '../leyyo/namespace.ts';

/** What a health check may return; returning nothing means `UP`. */
export interface CheckResult {
  readonly status: ComponentStatus;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** A check of one dependency the service needs (a database, a cache, another service). */
export interface HealthCheck {
  /** Lowercase kebab-case, e.g. `couchbase`, `payment-service`. */
  readonly name: string;
  /** A failing critical component makes the service `DOWN`, a non-critical one `DEGRADED`. Default: `true`. */
  readonly critical?: boolean;
  /** Overrides `INFRA_CHECK_TIMEOUT_MS` for this check. */
  readonly timeoutMs?: number;
  /**
   * The connection it checks (`connections` of `@leyyo/core`): the report shows whether it is
   * required and what uses it, and `INFRA_CRITICAL_REQUIRED` makes a required one critical.
   */
  readonly connection?: Connection;
  /**
   * Resolves with a {@link CheckResult}, or with anything else (nothing, `'PONG'`) for `UP`;
   * throwing means `DOWN`; the error is logged, never put in the report. The signal is aborted when the check runs out of time.
   */
  check(signal: AbortSignal): Promise<unknown>;
}

/** The result of one check in the readiness report. */
export interface ComponentReport {
  status: ComponentStatus;
  critical: boolean;
  durationMs: number;
  details?: Readonly<Record<string, unknown>>;
  /** For a connection: whether the application needs it to start (not `.optional()`). */
  required?: boolean;
  /** For a connection: what uses it (`OrderRepo`, `OrderListener`), when anything told it. */
  usedBy?: readonly string[];
}

/** The readiness report. */
export interface HealthReport {
  status: HealthStatus;
  /**
   * ISO 8601 time the report was created.
   * @see ISO 8601
   */
  timestamp: string;
  /** Why the service is `DOWN` regardless of its components, e.g. during shutdown. */
  reason?: string;
  components: Record<string, ComponentReport>;
}

const log = logger.named(FQN.of('HealthService'));

/**
 * How long a probe waits for the checks before it gets the last report: under the second a
 * Kubernetes probe waits by default.
 */
const STALE_AFTER_MS = 500;
/** The oldest report a probe may get while the checks run. */
const MAX_STALE_MS = 60_000;
/** How long a check that ignores its signal is not started again. */
const MAX_HUNG_MS = 30_000;

const CHECK_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/**
 * Runs the registered health checks and keeps the startup and shutdown state of the service.
 * The infra endpoints and the lifecycle use the shared instance, `health`.
 */
export interface HealthService {
  /**
   * Whether the application has started (the startup probe), with its routes warmed up when the
   * HTTP server warms them (`SERVER_SHOULD_WARM_UP`).
   */
  readonly isStarted: boolean;
  /** Whether the service is going down; every report is then `DOWN`. */
  readonly isShuttingDown: boolean;
  /**
   * Adds a check.
   * @throws {DeveloperError} `leyyo.infra.health.invalid-check-name`, `leyyo.infra.health.duplicate-check`.
   */
  register(check: HealthCheck): void;
  /** Marks startup complete, or gates startup and readiness on the owning lifecycle's predicate. */
  markStarted(isComplete?: () => boolean): void;
  /** From now on every report is `DOWN` with the given reason, without running the checks. */
  markShuttingDown(reason: string): void;
  /**
   * Only for tests: forgets every check, the cached report and the startup and shutdown state,
   * so a test of a library that registers on the shared `health` leaves nothing behind.
   */
  $testReset(): void;
  /**
   * Returns the cached report, or runs all checks in parallel; concurrent calls share one run. A run
   * that takes longer than half a second goes on in the background, and the last report answers.
   */
  check(): Promise<HealthReport>;
}

class HealthServiceImpl implements HealthService {
  private readonly _checks = new Map<string, HealthCheck>();
  private _startupComplete: (() => boolean) | undefined;
  private _shutdownReason: string | undefined;
  private _cached: { report: HealthReport; expiresAt: number } | undefined;
  private _pending: Promise<HealthReport> | undefined;
  /** The last finished report, for the probes that come while a check hangs. */
  private _last: { report: HealthReport; at: number } | undefined;
  /** The checks past their time limit that still run, with their start. */
  private readonly _hung = new Map<string, number>();
  /** The checks that failed last time: a failure is logged when a check starts failing, not on every probe. */
  private readonly _failing = new Set<string>();

  get isStarted(): boolean {
    // `SERVER_SHOULD_WARM_UP`: the routes are warmed up first, so no request competes with it.
    return (this._startupComplete?.() ?? false) && httpServer.isWarm;
  }

  get isShuttingDown(): boolean {
    return this._shutdownReason !== undefined;
  }

  register(check: HealthCheck): void {
    if (!CHECK_NAME.test(check.name)) {
      throw new DeveloperError(
        'leyyo.infra.health.invalid-check-name',
        `The health check name ${check.name} is not lowercase kebab-case`,
        {
          name: check.name,
          hint: 'Check names are keys of the readiness report and the health endpoints; they are lowercase kebab-case.',
          fix: "Name the check in lowercase kebab-case: health.register({ name: 'payment-service', check: () => ... }).",
        },
      );
    }
    if (this._checks.has(check.name)) {
      throw new DeveloperError(
        'leyyo.infra.health.duplicate-check',
        `The health check ${check.name} is registered twice`,
        {
          name: check.name,
          hint: 'The readiness report has one entry per check name; a second check of the same name would hide the first.',
          fix: `Register "${check.name}" once (e.g. in one @OnBootstrap hook), or give the second check another name.`,
        },
      );
    }
    this._checks.set(check.name, check);
    this._cached = undefined;
    this._last = undefined;
  }

  markStarted(isComplete: () => boolean = () => true): void {
    this._startupComplete = isComplete;
    this._cached = undefined;
    this._last = undefined;
  }

  markShuttingDown(reason: string): void {
    this._shutdownReason ??= reason;
    this._cached = undefined;
  }

  $testReset(): void {
    this._checks.clear();
    this._startupComplete = undefined;
    this._shutdownReason = undefined;
    this._cached = undefined;
    this._pending = undefined;
    this._last = undefined;
    this._hung.clear();
    this._failing.clear();
  }

  async check(): Promise<HealthReport> {
    const unavailable = this._unavailableReason();
    if (unavailable !== undefined) {
      return this._report('DOWN', {}, unavailable);
    }
    if (this._cached !== undefined && this._cached.expiresAt > Date.now()) {
      return this._cached.report;
    }
    this._pending ??= this._runChecks().finally(() => {
      this._pending = undefined;
    });
    const pending = this._pending;
    const last = this._last;
    if (last === undefined || Date.now() - last.at > MAX_STALE_MS) {
      return pending;
    }
    // One dependency that hangs would hold every probe for its whole time limit, and Kubernetes
    // takes a pod whose probe is slow out of the service, also for a check that is not critical.
    return (await timeLimits.outlasts(pending, STALE_AFTER_MS))
      ? this._unlessUnavailable(last.report)
      : pending;
  }

  /** The report, or `DOWN` when a shutdown began meanwhile. */
  private _unlessUnavailable(report: HealthReport): HealthReport {
    const unavailable = this._unavailableReason();
    return unavailable === undefined ? report : this._report('DOWN', {}, unavailable);
  }

  private _unavailableReason(): string | undefined {
    return (
      this._shutdownReason ??
      (this._startupComplete !== undefined && !this.isStarted ? 'starting' : undefined)
    );
  }

  private async _runChecks(): Promise<HealthReport> {
    const { checkTimeoutMs, cacheTtlMs, criticalRequired } = config.get(InfraConfig);
    const checks = [...this._checks.values()];
    const results = await Promise.all(
      checks.map(
        async (c) => [c.name, await this._runCheck(c, checkTimeoutMs, criticalRequired)] as const,
      ),
    );
    const components: Record<string, ComponentReport> = Object.fromEntries(results);
    // A shutdown that started while the checks were running wins over their result.
    const unavailable = this._unavailableReason();
    if (unavailable !== undefined) {
      return this._report('DOWN', {}, unavailable);
    }
    const report = this._report(this._statusOf(Object.values(components)), components);
    this._last = { report, at: Date.now() };
    if (cacheTtlMs > 0) {
      this._cached = { report, expiresAt: Date.now() + cacheTtlMs };
    }
    return report;
  }

  private async _runCheck(
    check: HealthCheck,
    defaultTimeoutMs: number,
    isRequiredCritical: boolean,
  ): Promise<ComponentReport> {
    const connection = check.connection;
    const critical =
      (isRequiredCritical && connection?.isRequired === true) || (check.critical ?? true);
    const startedAt = performance.now();
    let report: ComponentReport;
    try {
      const result = await this._withTimeout(check, check.timeoutMs ?? defaultTimeoutMs);
      report = { status: result?.status ?? 'UP', critical, durationMs: 0 };
      if (result?.details !== undefined) {
        report.details = result.details;
      }
      if (this._failing.delete(check.name)) {
        log.info('a health check passes again', { check: check.name });
      }
    } catch (e) {
      // The report may be public (`/infra/ready` with `INFRA_PUBLIC_READY_DETAILS`); the error of
      // a driver may name hosts, users or queries, so it goes to the log only. Once per outage:
      // a probe every few seconds would repeat it (vs-nestjs, 2026-12-11).
      if (!this._failing.has(check.name)) {
        this._failing.add(check.name);
        log.warn('a health check failed', e, { check: check.name });
      } else {
        log.debug('a health check still fails', e, { check: check.name });
      }
      report = { status: 'DOWN', critical, durationMs: 0 };
    }
    report.durationMs = Math.round((performance.now() - startedAt) * 100) / 100;
    if (connection !== undefined) {
      report.required = connection.isRequired;
      if (connection.users.length > 0) {
        report.usedBy = [...connection.users];
      }
    }
    return report;
  }

  private _report(
    status: HealthStatus,
    components: Record<string, ComponentReport>,
    reason?: string,
  ): HealthReport {
    const report: HealthReport = {
      status,
      timestamp: new Date().toISOString(),
      components,
    };
    if (reason !== undefined) {
      report.reason = reason;
    }
    return report;
  }

  private _statusOf(components: readonly ComponentReport[]): HealthStatus {
    const failed = components.filter((c) => c.status === 'DOWN');
    if (failed.some((c) => c.critical)) {
      return 'DOWN';
    }
    return failed.length > 0 ? 'DEGRADED' : 'UP';
  }

  private _withTimeout(check: HealthCheck, timeoutMs: number): Promise<CheckResult | undefined> {
    const hungSince = this._hung.get(check.name);
    if (hungSince !== undefined && Date.now() - hungSince < MAX_HUNG_MS) {
      // Started again on every probe, a check that ignores its signal would pile up connections.
      return Promise.reject(new HealthCheckTimeoutError({ name: check.name, timeoutMs }));
    }
    const controller = new AbortController();
    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new HealthCheckTimeoutError({ name: check.name, timeoutMs });
        this._hung.set(check.name, startedAt);
        controller.abort(error);
        reject(error);
      }, timeoutMs);
      // Starting the check inside `then` turns a synchronous throw into a rejection.
      Promise.resolve()
        .then(() => check.check(controller.signal))
        .then((result) => {
          resolve(this._isResult(result) ? result : undefined);
        }, reject)
        .finally(() => {
          clearTimeout(timer);
          if (this._hung.get(check.name) === startedAt) {
            this._hung.delete(check.name);
          }
        });
    });
  }

  private _isResult(value: unknown): value is CheckResult {
    return (
      typeof value === 'object' &&
      value !== null &&
      (ComponentStatusItems as readonly unknown[]).includes((value as { status?: unknown }).status)
    );
  }
}

/** The health of the process: register checks here, `health.register({ name, check })`. */
export const health: HealthService = new HealthServiceImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.app-infra.health', () => {
  health.$testReset();
});
