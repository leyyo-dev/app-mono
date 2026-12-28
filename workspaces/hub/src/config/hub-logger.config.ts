import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The settings of the logger area, read from `HUB_LOGGER_*`. */
@Config(FQN, { prefix: 'HUB_LOGGER' })
export class HubLoggerConfig {
  /**
   * `HUB_LOGGER_SHOULD_FETCH_ON_START`: take the levels set from the central application when the
   * pod starts, so a pod set to `debug` stays there after a restart.
   */
  @Field('boolean')
  shouldFetchOnStart = true;
  /**
   * `HUB_LOGGER_CAN_SET_LEVELS`: whether the central application may set the levels of the
   * loggers through the hub; off by default, so its channel is not even listened to and the levels
   * are not asked at start (decided 2026-11-15: a forged `*: silent` would silence the service).
   */
  @Field('boolean')
  canSetLevels = false;
  /**
   * `HUB_LOGGER_SIGNING_KEY`: the key the messages of this area are signed with, at least 32 bytes;
   * it replaces `HUB_SIGNING_KEY` of `@leyyo/core` for this area only, when another publisher than
   * the others sends them (`docs/hooks.md` of leyyo/common-mono, section 6.12). Without it the
   * area takes `HUB_SIGNING_KEY`.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  signingKey: string | undefined;
  /** `HUB_LOGGER_PREVIOUS_SIGNING_KEY`: the key before it, accepted while a rotation runs. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  previousSigningKey: string | undefined;
}
