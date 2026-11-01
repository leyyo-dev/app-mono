import { ContentTooLargeError, ErrorDef } from '@leyyo/core';

/** A bulk request with more entries than `BULK_MAX_ENTRIES`; params `{ entries, maxEntries }`. */
@ErrorDef({
  message: 'The bulk request has {{entries}} entries, at most {{maxEntries}} are allowed',
  fqn: 'leyyo.bulk.BulkTooLargeError',
})
export class BulkTooLargeError extends ContentTooLargeError {}
