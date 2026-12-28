import { ContentTooLargeError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A bulk request with more entries than `BULK_MAX_ENTRIES`; params `{ entries, maxEntries }`. */
@ErrorDef(FQN, {
  message: 'The bulk request has {{entries}} entries, at most {{maxEntries}} are allowed',
})
export class BulkTooLargeError extends ContentTooLargeError {}
