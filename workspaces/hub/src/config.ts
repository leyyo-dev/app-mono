import { Config, Field } from '@leyyo/core';

/** The settings of the watched errors, read from `ERRORS_WATCH_*`. */
@Config('leyyo.hub.ErrorWatchConfig', { prefix: 'ERRORS_WATCH' })
export class ErrorWatchConfig {
  /**
   * `ERRORS_WATCH_SHOULD_FETCH_ON_START`: with a hub attached, take the errors the central
   * application watches when the pod starts (`errors.watched`), so a new pod tells of them too.
   */
  @Field('boolean') shouldFetchOnStart = true;
}
