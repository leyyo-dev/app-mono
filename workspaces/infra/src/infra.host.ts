import {
  Injectable,
  isolated,
  OnDrain,
  OnReady,
  OnServe,
  OnShutdown,
  processHost,
} from '@leyyo/core';
import { coreHooks } from './core-hooks.ts';
import { health } from './health/health.service.ts';
import { metrics } from './metrics/metrics.service.ts';
import { shutdown } from './shutdown.ts';

/** The signals that start the graceful shutdown. */
export const SHUTDOWN_SIGNALS: readonly NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

/**
 * Puts the infra into the lifecycle: when the application gets ready the metrics start and the
 * shutdown signals are taken; once every check of the start passed the startup probe turns `UP`; when it drains the readiness probe
 * fails. The signals are owned here; never install own `SIGTERM` / `SIGINT` handlers. Signals and
 * the exit go through `processHost` of `@leyyo/core`, so on a runtime without signals (an edge
 * isolate) nothing is taken.
 */
@Injectable()
export class InfraHost {
  /** The function that stops each listener of a signal. */
  private readonly _listeners = new Map<NodeJS.Signals, () => void>();

  /**
   * Plugs the package into the contracts of the core again (a test reset of the core unplugs it;
   * otherwise nothing changes), starts the metrics (the HTTP server's request metrics reach them through `metricFactory` of the core),
   * warns about drain needs longer than the force exit and takes the
   * shutdown signals. In an isolated worker (`isolated` of `@leyyo/core`) it does nothing: the
   * worker runs one call of the main thread, which serves the metrics and the probes and takes the
   * signals; its metrics go to the main thread.
   */
  @OnReady()
  start(): void {
    if (isolated.isWorker) {
      return;
    }
    coreHooks.plug();
    metrics.start();
    // Drain needs told before the config was loaded are checked now.
    shutdown.check();
    for (const signal of SHUTDOWN_SIGNALS) {
      // A repeated signal must not start a second shutdown; the listener also keeps Node from exiting.
      const listener = (): void => {
        if (shutdown.isRunning) {
          return;
        }
        void shutdown.run(`received ${signal}`).then(
          (code) => {
            processHost.exit(code);
          },
          () => {
            processHost.exit(1);
          },
        );
      };
      this._listeners.set(signal, processHost.onSignal(signal, listener));
    }
  }

  /**
   * Marks the service started (the startup probe turns `UP`) once every check of the start passed
   * (`@OnServe` of `@leyyo/core`), so a start that fails never reports `UP`, not even for a moment.
   */
  @OnServe()
  serve(): void {
    if (!isolated.isWorker) {
      health.markStarted();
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
    for (const stop of this._listeners.values()) {
      stop();
    }
    this._listeners.clear();
  }
}
