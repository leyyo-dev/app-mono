import { BadRequestError, ErrorDef } from '@leyyo/core';

/** The body of a bulk request is not entries by key; params `{ field }` or `{ key, field }`. */
@ErrorDef({
  message: 'The bulk request is not valid: {{field}}',
  fqn: 'leyyo.bulk.BulkBodyInvalidError',
})
export class BulkBodyInvalidError extends BadRequestError {}
