import { ErrorDef, RequestHeaderFieldsTooLargeError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A bulk entry with more headers than `BULK_ENTRY_MAX_HEADERS`, or more bytes of them than
 * `BULK_ENTRY_MAX_HEADER_BYTES`; it is answered alone. Params `{ headers, bytes, maxHeaders,
 * maxBytes }`.
 */
@ErrorDef(FQN, {
  message: 'The headers of a bulk entry are too large',
})
export class BulkHeadersTooLargeError extends RequestHeaderFieldsTooLargeError {}
