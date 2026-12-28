import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The settings of product analytics, read from `ANALYTICS_*`. */
@Config(FQN, { prefix: 'ANALYTICS' })
export class AnalyticsConfig {
  /** `ANALYTICS_FLUSH_MS`: how often the waiting events are sent; `0` sends only full batches and at shutdown. */
  @Field('leyyo.core.Integer')
  flushMs = 10_000;
  /** `ANALYTICS_BATCH_SIZE`: the most events of one call to a sink; a full batch is sent at once. */
  @Field('leyyo.core.Integer')
  batchSize = 100;
  /**
   * `ANALYTICS_MAX_QUEUE`: the most events kept per sink while it cannot be reached; beyond it the
   * oldest are dropped (and counted in a warning), so a sink that is down never fills the memory.
   */
  @Field('leyyo.core.Integer')
  maxQueue = 10_000;
  /** `ANALYTICS_SHUTDOWN_TIMEOUT_MS`: how long the last send at shutdown may take. */
  @Field('leyyo.core.Integer')
  shutdownTimeoutMs = 5_000;
}
