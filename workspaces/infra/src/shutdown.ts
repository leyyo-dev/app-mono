import { setTimeout as delay } from 'node:timers/promises';
import {
  CommonConfig,
  config,
  deployment,
  lifecycle,
  LifecycleConfig,
  logger,
  processHost,
  testResets,
  type HookReport,
  type StopOptions,
} from '@leyyo/core';
import { InfraConfig } from './config/infra.config.ts';
import { health } from './health/health.service.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('Shutdown'));
/** The most the stop's time is shorter than the force exit: room for the exit code and the log. */
const MAX_MARGIN_MS = 500;
/** How long the load balancer gets to notice the readiness probe when nothing says it. */
const DRAIN_DELAY_MS = 5000;
/** The longest delay of a Node.js timer; a longer time limit fires at once. */
const MAX_TIMER_MS = 2_147_483_647;
/**
 * The graceful shutdown: the readiness probe fails first, the load balancer gets
 * `INFRA_DRAIN_DELAY_MS` to notice it (none on a developer machine), then the lifecycle stops (the HTTP server closes when the
 * application drains, the services close their resources in `@OnDrain` / `@OnShutdown`). A stop
 * longer than `INFRA_FORCE_EXIT_AFTER_MS`, counted from the end of the drain delay, ends the
 * process with 1; the whole shutdown takes at most the sum of both.
 */
export interface Shutdown {
  /** Whether a shutdown has started. */
  readonly isRunning: boolean;
  /**
   * Tells how long `owner` needs to drain at most (a scheduler: its wait for the running runs and
   * the final writes). A need longer than `INFRA_FORCE_EXIT_AFTER_MS` is warned about once, when
   * the config is loaded (else at `check`): the process would exit with 1 in the middle of it.
   * A later call of the same owner replaces its need.
   * @param owner Who drains, for the log: `scheduler`.
   * @param ms The longest time its drain takes.
   */
  need(owner: string, ms: number): void;
  /**
   * Warns once per owner whose drain need (`need`) is longer than `INFRA_FORCE_EXIT_AFTER_MS`;
   * the infra host calls it when the application gets ready.
   */
  check(): void;
  /**
   * Shuts the application down once; later calls get the same result. Resolves with the exit
   * code: 0, or 1 when a hook failed.
   * The stop gets `deadlineMs`: `INFRA_FORCE_EXIT_AFTER_MS` less a margin (a tenth of it, at most
   * 500 ms), so the lifecycle shares among its steps the time the process really has and ends
   * before the force exit cuts it.
   * @param reason Why the service goes down, shown by the readiness probe.
   * @param stop Stops the application; the global lifecycle by default
   * (`lifecycle.stop({ deadlineMs })`).
   */
  run(
    reason: string,
    stop?: (options: StopOptions) => Promise<readonly HookReport[]>,
  ): Promise<number>;
  /** Back to how it was created: no run, no needs, no warnings. Only for tests. */
  $testReset(): void;
}

class ShutdownImpl implements Shutdown {
  private _running: Promise<number> | undefined;
  /** What each owner needs to drain, in milliseconds (`need`). */
  private readonly _needs = new Map<string, number>();
  /** The owners already warned about. */
  private readonly _warned = new Set<string>();

  get isRunning(): boolean {
    return this._running !== undefined;
  }

  need(owner: string, ms: number): void {
    this._needs.set(owner, ms);
    if (config.isLoaded) {
      this.check();
    }
  }

  check(): void {
    const { forceExitAfterMs } = config.get(InfraConfig);
    const { stopTimeoutMs } = config.get(LifecycleConfig);
    // Both end the stop: the lifecycle takes the shorter one.
    const limitMs = Math.min(forceExitAfterMs, stopTimeoutMs);
    const drainDelayMs = this._drainDelayMs();
    for (const [owner, needMs] of this._needs) {
      if (needMs <= limitMs || this._warned.has(owner)) {
        continue;
      }
      this._warned.add(owner);
      const suggestedMs = Math.ceil(needMs / 1000) * 1000 + 5000;
      const keys = [
        ...(needMs > forceExitAfterMs ? ['INFRA_FORCE_EXIT_AFTER_MS'] : []),
        ...(needMs > stopTimeoutMs ? ['LIFECYCLE_STOP_TIMEOUT_MS'] : []),
      ];
      log.warn('a drain takes longer than the shutdown allows', {
        owner,
        needMs,
        forceExitAfterMs,
        stopTimeoutMs,
        hint: 'The stop ends at the shorter of INFRA_FORCE_EXIT_AFTER_MS (counted after INFRA_DRAIN_DELAY_MS) and LIFECYCLE_STOP_TIMEOUT_MS, in the middle of a longer drain: runs stay running, locks stay held.',
        fix: `Set ${keys.map((k) => `${k}=${String(suggestedMs)}`).join(', ')} and the Kubernetes terminationGracePeriodSeconds above ${String(Math.ceil((drainDelayMs + suggestedMs) / 1000))}, or shorten the drain of ${owner}.`,
      });
    }
  }

  run(
    reason: string,
    stop: (options: StopOptions) => Promise<readonly HookReport[]> = (o) => lifecycle.stop(o),
  ): Promise<number> {
    this._running ??= this._run(reason, stop);
    return this._running;
  }

  $testReset(): void {
    this._running = undefined;
    this._needs.clear();
    this._warned.clear();
  }

  /**
   * Never rejects: a failure anywhere (the config, the log, the stop) ends with 1, and the force
   * exit ends the process even when its log line throws.
   */
  private async _run(
    reason: string,
    stop: (options: StopOptions) => Promise<readonly HookReport[]>,
  ): Promise<number> {
    let force: NodeJS.Timeout | undefined;
    try {
      const { forceExitAfterMs } = config.get(InfraConfig);
      const drainDelayMs = this._drainDelayMs();
      health.markShuttingDown(reason);
      log.info('shutting down', { reason, drainDelayMs, forceExitAfterMs });
      await delay(drainDelayMs);
      // The limit covers the stop itself, not the drain delay before it: the drain of the
      // services (`@OnDrain`) gets the whole of it.
      // `unref` keeps the timer from holding the process open once everything is closed.
      force = setTimeout(() => {
        try {
          log.fatal('shutdown took too long', { forceExitAfterMs });
        } catch {
          // The exit code says it; a log that cannot be written never keeps the process up.
        }
        processHost.exit(1);
      }, forceExitAfterMs).unref();
      const reports = await stop({ deadlineMs: this._deadlineOf(forceExitAfterMs) });
      return reports.some((r) => r.error !== undefined) ? 1 : 0;
    } catch (e) {
      try {
        log.error('shutdown failed', e);
      } catch {
        // The exit code says it; a log that cannot be written never keeps the process up.
      }
      return 1;
    } finally {
      clearTimeout(force);
    }
  }

  /** `INFRA_DRAIN_DELAY_MS`; unset, none on a developer machine, where no load balancer looks. */
  private _drainDelayMs(): number {
    const { drainDelayMs } = config.get(InfraConfig);
    if (drainDelayMs !== undefined) {
      return drainDelayMs;
    }
    const { isLocal, kubernetesServiceHost } = config.get(CommonConfig);
    const isDeveloper =
      isLocal || (deployment.environment === 'development' && kubernetesServiceHost === undefined);
    return isDeveloper ? 0 : DRAIN_DELAY_MS;
  }

  /**
   * The time the stop may take: the force exit less a margin (a tenth of it, at most
   * `MAX_MARGIN_MS`), so the lifecycle's last log flush ends before the process is cut; at least
   * 1 ms and at most the longest timer, the range `lifecycle.stop` takes.
   */
  private _deadlineOf(forceExitAfterMs: number): number {
    const marginMs = Math.min(MAX_MARGIN_MS, Math.floor(forceExitAfterMs / 10));
    return Math.min(MAX_TIMER_MS, Math.max(1, forceExitAfterMs - marginMs));
  }
}

/** The shutdown of the process. */
export const shutdown: Shutdown = new ShutdownImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.app-infra.shutdown', () => {
  shutdown.$testReset();
});
