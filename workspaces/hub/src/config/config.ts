import { Config, Field } from '@leyyo/core';

/** The settings of the config area, read from `HUB_CONFIG_*`. */
@Config('leyyo.hub.HubConfigConfig', { prefix: 'HUB_CONFIG' })
export class HubConfigConfig {
  /**
   * `HUB_CONFIG_SHOULD_FETCH_ON_START`: take the values the central application set from it when
   * the pod starts, so a pod started after a change has it too.
   */
  @Field('boolean') shouldFetchOnStart = true;
}
