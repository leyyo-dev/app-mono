import { Config, Field } from '@leyyo/core';

/** The settings of the errors area, read from `HUB_ERRORS_*`. */
@Config('leyyo.hub.HubErrorsConfig', { prefix: 'HUB_ERRORS' })
export class HubErrorsConfig {
  /**
   * `HUB_ERRORS_SHOULD_FETCH_ON_START`: take the errors the central application watches when the
   * pod starts (`errors.watched`), so a new pod tells of them too.
   */
  @Field('boolean') shouldFetchOnStart = true;
}
