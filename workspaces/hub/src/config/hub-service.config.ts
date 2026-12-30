import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The settings of the service area, read from `HUB_SERVICE_*`. */
@Config(FQN, { prefix: 'HUB_SERVICE' })
export class HubServiceConfig {
  /**
   * `HUB_SERVICE_APPLICATION`: the code of the application this service belongs to (`billing`). Never
   * guessed from the name of the service: without it nothing is announced, with a warning at start.
   */
  @Field('leyyo.core.PlainText | undefined')
  application: string | undefined;
  /** `HUB_SERVICE_COMPONENT`: the code of its part in the application (`api`); needed too. */
  @Field('leyyo.core.PlainText | undefined')
  component: string | undefined;
  /**
   * `HUB_SERVICE_ENVIRONMENT`: the code of the deployment (`prod-eu`); needed too. It is free, unlike
   * `DEPLOY_ENV`, which has four fixed values and cannot tell two productions apart.
   */
  @Field('leyyo.core.PlainText | undefined')
  environment: string | undefined;
  /** `HUB_SERVICE_NAME`: a name to show in the central application, when wanted. */
  @Field('leyyo.core.PlainText | undefined')
  name: string | undefined;
  /**
   * `HUB_SERVICE_INTERVAL_MS`: the longest time between two announcements (5 minutes by default, at
   * least 1 minute). Each wait is up to a tenth shorter, so pods started together drift apart.
   */
  @Field('leyyo.core.Integer<{ min: 60000, max: 2147483647 }>')
  intervalMs = 300_000;
}
