import { httpClients } from '@leyyo/http';
import type { AnalyticsEvent, AnalyticsSink } from '../analytics.ts';

/** Options of `new AmplitudeSink(...)`. */
export interface AmplitudeSinkOptions {
  /**
   * The name of the HTTP client of Amplitude, attached by the application with its host
   * (`https://api2.amplitude.com`, `https://api.eu.amplitude.com`).
   */
  readonly client: string;
  /** The API key of the project; it goes in the body, as Amplitude asks. */
  readonly apiKey: string;
  /** The name of the sink; `amplitude` by default. */
  readonly name?: string;
}

/**
 * Amplitude: `POST /batch` (the Batch Event Upload API, for server-side volumes) with
 * `{ api_key, events }`; the user is the `user_id`, the event's id its `insert_id`, so Amplitude
 * counts a batch sent twice once.
 */
export class AmplitudeSink implements AnalyticsSink {
  readonly name: string;

  constructor(private readonly _options: AmplitudeSinkOptions) {
    this.name = _options.name ?? 'amplitude';
  }

  /**
   *
   */
  async send(events: readonly AnalyticsEvent[]): Promise<void> {
    await httpClients.get(this._options.client).post('/batch', {
      api_key: this._options.apiKey,
      events: events.map((e) => ({
        event_type: e.name,
        user_id: e.userId,
        insert_id: e.id,
        time: e.at.getTime(),
        event_properties: e.properties,
      })),
    });
  }
}
