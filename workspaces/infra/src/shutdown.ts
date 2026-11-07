import { setTimeout as delay } from 'node:timers/promises';
import { config, lifecycle, logger, type HookReport } from '@leyyo/core';
import { InfraConfig } from './config/infra.config.ts';
import { health } from './health/health.service.ts';

const log = logger.named('leyyo.infra.Shutdown');

/**
 * The graceful shutdown: the readiness probe fails first, the load balancer gets
 * `INFRA_DRAIN_DELAY_MS` to notice it, then the lifecycle stops (the HTTP server closes when the
 * application drains, the services close their resources in `@OnDrain` / `@OnShutdown`). A
 * shutdown longer than `INFRA_FORCE_EXIT_AFTER_MS` ends the process with 1.
 */
export class Shutdown {
  private _running: Promise<number> | undefined;

  /** Whether a shutdown has started. */
  get isRunning(): boolean {
    return this._running !== undefined;
  }

  /**
   * Shuts the application down once; later calls get the same result. Resolves with the exit
   * code: 0, or 1 when a hook failed.
   * @param reason Why the service goes down, shown by the readiness probe.
   * @param stop Stops the application; the global lifecycle by default.
   */
  run(
    reason: string,
    stop: () => Promise<readonly HookReport[]> = () => lifecycle.stop(),
  ): Promise<number> {
    this._running ??= this._run(reason, stop);
    return this._running;
  }

  private async _run(reason: string, stop: () => Promise<readonly HookReport[]>): Promise<number> {
    const { drainDelayMs, forceExitAfterMs } = config.get(InfraConfig);
    health.markShuttingDown(reason);
    log.info('shutting down', { reason, drainDelayMs });
    // `unref` keeps the timer from holding the process open once everything is closed.
    const force = setTimeout(() => {
      log.fatal('shutdown took too long', { forceExitAfterMs });
      process.exit(1);
    }, forceExitAfterMs).unref();
    try {
      await delay(drainDelayMs);
      const reports = await stop();
      return reports.some((r) => r.error !== undefined) ? 1 : 0;
    } catch (e) {
      log.error('shutdown failed', e);
      return 1;
    } finally {
      clearTimeout(force);
    }
  }
}

/** The shutdown of the process. */
export const shutdown = new Shutdown();
