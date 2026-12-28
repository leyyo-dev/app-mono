import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The settings of the error reports area, read from `HUB_ERROR_REPORTS_*`. */
@Config(FQN, { prefix: 'HUB_ERROR_REPORTS' })
export class HubErrorReportsConfig {
  /**
   * `HUB_ERROR_REPORTS_SHOULD_FETCH_ON_START`: take the rules the central application set when the
   * pod starts (`error-reports.rules`), so a new pod reports the same errors as the others.
   */
  @Field('boolean')
  shouldFetchOnStart = true;
  /**
   * `HUB_ERROR_REPORTS_CAN_SET_RULES`: whether the central application may choose the errors
   * reported beside the mandatory ones (a Sentry project, an error server) through the hub; off by
   * default, like the other areas that change what a service does (decided 2026-11-15): its channel
   * is not listened to and the rules are not asked at start.
   */
  @Field('boolean')
  canSetRules = false;
  /**
   * `HUB_ERROR_REPORTS_SIGNING_KEY`: the key the messages of this area are signed with, at least 32
   * bytes; it replaces `HUB_SIGNING_KEY` of `@leyyo/core` for this area only (`docs/hooks.md` of
   * leyyo/common-mono, section 6.12). Without it the area takes `HUB_SIGNING_KEY`.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  signingKey: string | undefined;
  /** `HUB_ERROR_REPORTS_PREVIOUS_SIGNING_KEY`: the key before it, accepted while a rotation runs. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  previousSigningKey: string | undefined;
}
