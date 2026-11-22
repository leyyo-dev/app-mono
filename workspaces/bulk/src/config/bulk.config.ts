import { Config, Field } from '@leyyo/core';

/** Settings of `POST /{basic-name}/bulk` (`BULK_*`). The body size is the HTTP server's limit. */
@Config('leyyo.bulk.BulkConfig', { prefix: 'BULK' })
export class BulkConfig {
  /** The most entries of one bulk request; more is answered with 413 (`BULK_MAX_ENTRIES`). */
  @Field('leyyo.core.Integer') maxEntries = 50;
  /** Entries handled at the same time (`BULK_CONCURRENCY`). */
  @Field('leyyo.core.Integer') concurrency = 10;
  /**
   * Headers an entry may never set itself (`BULK_ENTRY_DENIED_HEADERS`, any case): where the call
   * comes from and who the caller is. The entry gets the bulk request's values of them, so it can
   * never choose its address (rate limits, known IPs, geo) or its caller fields. Add the header
   * of the gateway when it is renamed (`Caller` by default) or another header a proxy writes.
   */
  @Field('List<leyyo.core.PlainText>') entryDeniedHeaders: string[] = [
    'forwarded',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
    'caller',
  ];
}
