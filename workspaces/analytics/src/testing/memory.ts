import { ServiceUnavailableError } from '@leyyo/core';
import type { AnalyticsEvent, AnalyticsSink } from '../analytics.ts';

/** A sink in memory, for tests: keeps every batch it was sent; `isDown` fails every send. */
export class AnalyticsSinkMemory implements AnalyticsSink {
  /** Fails every send while it is `true`, as a service that cannot be reached. */
  isDown = false;
  /** The batches it took, in order. */
  readonly batches: (readonly AnalyticsEvent[])[] = [];

  /** @param name The name of the sink; `memory` by default. */
  constructor(readonly name = 'memory') {}

  /** Every event it took, in order. */
  get events(): readonly AnalyticsEvent[] {
    return this.batches.flat();
  }

  /**
   *
   */
  send(events: readonly AnalyticsEvent[]): Promise<void> {
    if (this.isDown) {
      return Promise.reject(new ServiceUnavailableError({ sink: this.name }));
    }
    this.batches.push(events);
    return Promise.resolve();
  }
}
