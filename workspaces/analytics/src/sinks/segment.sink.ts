import { httpClients } from '@leyyo/http';
import type { AnalyticsEvent, AnalyticsSink } from '../analytics.ts';

/** Options of `new SegmentSink(...)`. */
export interface SegmentSinkOptions {
  /**
   * The name of the HTTP client of Segment, attached by the application with its host
   * (`https://api.segment.io`, `https://events.eu1.segmentapis.com`) and the write key as the user of
   * `basicAuth` (an empty password).
   */
  readonly client: string;
  /** The name of the sink; `segment` by default. */
  readonly name?: string;
}

/**
 * Segment (and the services that take its API, such as RudderStack): `POST /v1/batch` with
 * `track` calls; the user is the `userId`, the event's id its `messageId`, so Segment counts a
 * batch sent twice once.
 */
export class SegmentSink implements AnalyticsSink {
  readonly name: string;

  constructor(private readonly _options: SegmentSinkOptions) {
    this.name = _options.name ?? 'segment';
  }

  /**
   *
   */
  async send(events: readonly AnalyticsEvent[]): Promise<void> {
    await httpClients.get(this._options.client).post('/v1/batch', {
      batch: events.map((e) => ({
        type: 'track',
        event: e.name,
        userId: e.userId,
        messageId: e.id,
        timestamp: e.at.toISOString(),
        properties: e.properties,
      })),
    });
  }
}
