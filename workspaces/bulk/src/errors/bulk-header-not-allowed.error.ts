import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A bulk entry that sets a header it may not (`BULK_ENTRY_HEADERS`); it is answered alone.
 * Params `{ header }`.
 */
@ErrorDef(FQN, {
  message: 'A bulk entry may not set the header {{header}}',
})
export class BulkHeaderNotAllowedError extends BadRequestError {}
