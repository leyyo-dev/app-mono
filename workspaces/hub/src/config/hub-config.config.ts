import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The settings of the config area, read from `HUB_CONFIG_*`. */
@Config(FQN, { prefix: 'HUB_CONFIG' })
export class HubConfigConfig {
  /**
   * `HUB_CONFIG_SHOULD_FETCH_ON_START`: take the values the central application set from it when
   * the pod starts, so a pod started after a change has it too.
   */
  @Field('boolean')
  shouldFetchOnStart = true;
  /**
   * `HUB_CONFIG_CAN_CHANGE`: whether the central application may change config and settings values
   * through the hub; off by default, so its channel is not even listened to and the values are not
   * asked at start (decided 2026-11-15). The schemas are declared either way.
   */
  @Field('boolean')
  canChange = false;
  /**
   * `HUB_CONFIG_SIGNING_KEY`: the key the messages of this area are signed with, at least 32 bytes;
   * it replaces `HUB_SIGNING_KEY` of `@leyyo/core` for this area only, when another publisher than
   * the others sends them (`docs/hooks.md` of leyyo/common-mono, section 6.12). Without it the
   * area takes `HUB_SIGNING_KEY`.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  signingKey: string | undefined;
  /** `HUB_CONFIG_PREVIOUS_SIGNING_KEY`: the key before it, accepted while a rotation runs. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  previousSigningKey: string | undefined;
}
