import { Config, Field } from '@leyyo/core';

/** Settings of `POST /{basic-name}/bulk` (`BULK_*`). The body size is the HTTP server's limit. */
@Config('leyyo.bulk.BulkConfig', { prefix: 'BULK' })
export class BulkConfig {
  /** The most entries of one bulk request; more is answered with 413 (`BULK_MAX_ENTRIES`). */
  @Field('leyyo.core.Integer') maxEntries = 50;
  /** Entries handled at the same time (`BULK_CONCURRENCY`). */
  @Field('leyyo.core.Integer') concurrency = 10;
}
