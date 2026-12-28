import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** Settings of `POST /{basic-name}/bulk` (`BULK_*`). The body size is the HTTP server's limit. */
@Config(FQN, { prefix: 'BULK' })
export class BulkConfig {
  /** The most entries of one bulk request; more is answered with 413 (`BULK_MAX_ENTRIES`). */
  @Field('leyyo.core.Integer')
  maxEntries = 50;
  /** Entries handled at the same time (`BULK_CONCURRENCY`). */
  @Field('leyyo.core.Integer')
  concurrency = 10;
  /**
   * The headers an entry may set itself (`BULK_ENTRY_HEADERS`, any case); an entry with another
   * one is answered alone with 400 (`BulkHeaderNotAllowedError`). The headers of who the caller
   * is and where the call comes from (`authorization`, `cookie`, `host`, `forwarded`, `dpop`,
   * `baggage`, ...) can never be listed: the start fails (`leyyo.bulk.header-not-allowable`), so
   * every entry runs as the caller of the bulk request.
   */
  @Field('List<leyyo.core.PlainText>')
  entryHeaders: string[] = [
    'accept',
    'accept-language',
    'if-match',
    'if-none-match',
    'if-modified-since',
    'if-unmodified-since',
    'idempotency-key',
    'prefer',
  ];
  /**
   * More headers no entry may ever set, beside the fixed ones (`BULK_ENTRY_DENIED_HEADERS`, any
   * case): the header of a gateway that is renamed, another header a proxy writes.
   */
  @Field('List<leyyo.core.PlainText>')
  entryDeniedHeaders: string[] = [];
  /**
   * The cookies of the bulk request its entries get (`BULK_INHERITED_COOKIES`, by name); all of
   * them when not set, none when empty. An entry never sends a cookie of its own.
   */
  @Field('List<leyyo.core.PlainText> | undefined')
  inheritedCookies: string[] | undefined;
  /** The most headers an entry may set (`BULK_ENTRY_MAX_HEADERS`); more is 431. */
  @Field('leyyo.core.Integer')
  entryMaxHeaders = 20;
  /** The most bytes of the names and values of an entry's headers (`BULK_ENTRY_MAX_HEADER_BYTES`). */
  @Field('leyyo.core.Integer')
  entryMaxHeaderBytes = 8192;
  /**
   * The time a bulk request may take (`BULK_TIMEOUT_MS`): an entry not answered by then is
   * answered with 504 (`BulkTimeoutError`), one not started is not run.
   */
  @Field('leyyo.core.Integer')
  timeoutMs = 30_000;
  /**
   * The most bytes of the bodies of the results of one bulk request, as JSON
   * (`BULK_MAX_RESPONSE_BYTES`): a result past it is answered with 507
   * (`BulkResultTooLargeError`) instead of its body, and the entries not started are not run.
   */
  @Field('leyyo.core.Integer')
  maxResponseBytes = 5 * 1024 * 1024;
}
