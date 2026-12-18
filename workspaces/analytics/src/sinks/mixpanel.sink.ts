import { httpClients } from '@leyyo/http';
import type { AnalyticsEvent, AnalyticsSink } from '../analytics.ts';

/** Options of `new MixpanelSink(...)`. */
export interface MixpanelSinkOptions {
  /**
   * The name of the HTTP client of Mixpanel, attached by the application with its host
   * (`https://api.mixpanel.com`, `https://api-eu.mixpanel.com`) and a service account as `basicAuth`.
   */
  readonly client: string;
  /** The project id, which a service account must name. */
  readonly projectId: string;
  /** The name of the sink; `mixpanel` by default. */
  readonly name?: string;
}

/**
 * Mixpanel: `POST /import?strict=1&project_id=...`; the user is the `distinct_id`, the event's id
 * its `$insert_id`, so Mixpanel counts a batch sent twice once. Unlike `/track`, the import takes
 * events of any age, so a batch held while Mixpanel was down still counts.
 */
export class MixpanelSink implements AnalyticsSink {
  readonly name: string;

  constructor(private readonly _options: MixpanelSinkOptions) {
    this.name = _options.name ?? 'mixpanel';
  }

  /**
   *
   */
  async send(events: readonly AnalyticsEvent[]): Promise<void> {
    await httpClients.get(this._options.client).post(
      '/import',
      events.map((e) => ({
        event: e.name,
        properties: {
          ...e.properties,
          time: e.at.getTime(),
          distinct_id: e.userId,
          $insert_id: e.id,
        },
      })),
      { query: { strict: 1, project_id: this._options.projectId } },
    );
  }
}
