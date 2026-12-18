import { httpClients } from '@leyyo/http';
import type { AnalyticsEvent, AnalyticsSink } from '../analytics.ts';

/** Options of `new PostHogSink(...)`. */
export interface PostHogSinkOptions {
  /**
   * The name of the HTTP client of PostHog, attached by the application with its host
   * (`https://eu.i.posthog.com`, `https://us.i.posthog.com` or a self-hosted one).
   */
  readonly client: string;
  /** The project API key (`phc_...`); it goes in the body, as PostHog asks. */
  readonly apiKey: string;
  /** The name of the sink; `posthog` by default. */
  readonly name?: string;
}

/**
 * PostHog: `POST /batch/` with `{ api_key, batch }`; the user is the `distinct_id`, the event's id
 * its `uuid`, so PostHog counts a batch sent twice once.
 */
export class PostHogSink implements AnalyticsSink {
  readonly name: string;

  constructor(private readonly _options: PostHogSinkOptions) {
    this.name = _options.name ?? 'posthog';
  }

  /**
   *
   */
  async send(events: readonly AnalyticsEvent[]): Promise<void> {
    await httpClients.get(this._options.client).post('/batch/', {
      api_key: this._options.apiKey,
      batch: events.map((e) => ({
        event: e.name,
        distinct_id: e.userId,
        uuid: e.id,
        timestamp: e.at.toISOString(),
        properties: e.properties,
      })),
    });
  }
}
