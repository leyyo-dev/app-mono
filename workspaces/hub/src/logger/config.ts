import { Config, Field } from '@leyyo/core';

/** The settings of the logger area, read from `HUB_LOGGER_*`. */
@Config('leyyo.hub.HubLoggerConfig', { prefix: 'HUB_LOGGER' })
export class HubLoggerConfig {
  /**
   * `HUB_LOGGER_SHOULD_FETCH_ON_START`: take the levels set from the central application when the
   * pod starts, so a pod set to `debug` stays there after a restart.
   */
  @Field('boolean') shouldFetchOnStart = true;
}
