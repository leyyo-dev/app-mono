import { Config, Field, Secret } from '@leyyo/core';

/** The settings of the errors area, read from `HUB_ERRORS_*`. */
@Config('leyyo.hub.HubErrorsConfig', { prefix: 'HUB_ERRORS' })
export class HubErrorsConfig {
  /**
   * `HUB_ERRORS_SHOULD_FETCH_ON_START`: take the errors the central application watches when the
   * pod starts (`errors.watched`), so a new pod tells of them too.
   */
  @Field('boolean') shouldFetchOnStart = true;
  /**
   * `HUB_ERRORS_CAN_WATCH`: whether the central application may name the errors it watches
   * through the hub; off by default, so its channel is not even listened to and the names are not
   * asked at start (decided 2026-11-15: a forged `{ "on": ["*"] }` would send every error up).
   */
  @Field('boolean') canWatch = false;
  /**
   * `HUB_ERRORS_MAX_WATCHED`: the names of errors watched at most (1000 by default); a name past it
   * is skipped with a warning, so the hub never grows the list without end and the check of a new
   * error class stays short.
   */
  @Field('integer') maxWatched = 1000;
  /**
   * `HUB_ERRORS_SIGNING_KEY`: the key the messages of this area are signed with, at least 32 bytes;
   * it replaces `HUB_SIGNING_KEY` of `@leyyo/core` for this area only, when another publisher than
   * the others sends them (`docs/hooks.md` of leyyo/common-mono, section 6.12). Without it the
   * area takes `HUB_SIGNING_KEY`.
   */
  @Field('text | undefined') @Secret() signingKey: string | undefined;
  /** `HUB_ERRORS_PREVIOUS_SIGNING_KEY`: the key before it, accepted while a rotation runs. */
  @Field('text | undefined') @Secret() previousSigningKey: string | undefined;
}
