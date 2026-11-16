import { Injectable, OnDrain, OnReady, OnShutdown } from '@leyyo/core';
import { httpServerMetrics } from '@leyyo/server';
import { coreHooks } from './core-hooks.ts';
import { health } from './health/health.service.ts';
import { metrics } from './metrics/metrics.service.ts';
import { shutdown } from './shutdown.ts';

/** The signals that start the graceful shutdown. */
export const SHUTDOWN_SIGNALS: readonly NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

/**
 * Puts the infra into the lifecycle: when the application gets ready the metrics start, the
 * startup probe turns `UP` and the shutdown signals are taken; when it drains the readiness probe
 * fails. The signals are owned here; never install own `SIGTERM` / `SIGINT` handlers.
 */
@Injectable()
export class InfraHost {
  private readonly _listeners = new Map<NodeJS.Signals, () => void>();

  /**
   * Plugs the package into the contracts of the core again (a test reset of the core unplugs it;
   * otherwise nothing changes), starts the metrics (the HTTP server's request metrics with them),
   * marks the service started, warns about drain needs longer than the force exit and takes the
   * shutdown signals.
   */
  @OnReady()
  start(): void {
    coreHooks.plug();
    metrics.start();
    httpServerMetrics.attach(metrics);
    health.markStarted();
    // Drain needs told before the config was loaded are checked now.
    shutdown.check();
    for (const signal of SHUTDOWN_SIGNALS) {
      // A repeated signal must not start a second shutdown; the listener also keeps Node from exiting.
      const listener = (): void => {
        if (shutdown.isRunning) {
          return;
        }
        void shutdown.run(`received ${signal}`).then(
          (code) => process.exit(code),
          () => process.exit(1),
        );
      };
      this._listeners.set(signal, listener);
      process.on(signal, listener);
    }
  }

  /** Fails the readiness probe; also when the application stops without a signal. */
  @OnDrain()
  drain(): void {
    health.markShuttingDown('draining');
  }

  /** Lets the signals go. */
  @OnShutdown()
  stop(): void {
    for (const [signal, listener] of this._listeners) {
      process.off(signal, listener);
    }
    this._listeners.clear();
  }
}
