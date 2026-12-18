import {
  backgroundWork,
  config,
  Injectable,
  OnReady,
  OnShutdown,
  type StopWork,
} from '@leyyo/core';
import { analytics } from './analytics.ts';
import { AnalyticsConfig } from './config/analytics.config.ts';

/**
 * Sends the events of `analytics` while the application runs, every `ANALYTICS_FLUSH_MS`, and the
 * last ones at shutdown, within `ANALYTICS_SHUTDOWN_TIMEOUT_MS`. Put it into the container next to
 * the classes that emit the events.
 */
@Injectable()
export class AnalyticsHost {
  private _stop: StopWork | undefined;

  /** Starts sending every `ANALYTICS_FLUSH_MS`; nothing when it is `0`. */
  @OnReady()
  start(): void {
    const ms = config.get(AnalyticsConfig).flushMs;
    if (ms > 0) {
      this._stop = backgroundWork.every('leyyo.analytics.flush', ms, () => analytics.flush());
    }
  }

  /** Stops the loop and sends what waits; what the sink does not take in time stays unsent. */
  @OnShutdown()
  async stop(): Promise<void> {
    this._stop?.();
    this._stop = undefined;
    const limitMs = config.get(AnalyticsConfig).shutdownTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(1, limitMs));
      timer.unref();
    });
    try {
      await Promise.race([analytics.flush(), late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
