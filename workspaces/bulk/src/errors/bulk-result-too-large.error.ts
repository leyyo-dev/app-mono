import { ErrorDef, InsufficientStorageError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A bulk result whose body would take the results past `BULK_MAX_RESPONSE_BYTES`; it is answered
 * without its body. Params `{ maxBytes }`.
 */
@ErrorDef(FQN, {
  message: 'The results of the bulk request passed {{maxBytes}} bytes',
})
export class BulkResultTooLargeError extends InsufficientStorageError {}
