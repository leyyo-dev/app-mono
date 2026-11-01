import { BadRequestError, ErrorDef } from '@leyyo/core';

/** A bulk entry that calls the bulk endpoint itself; a bulk never runs another. Params `{ path }`. */
@ErrorDef({
  message: 'A bulk entry cannot call the bulk endpoint',
  fqn: 'leyyo.bulk.NestedBulkError',
})
export class NestedBulkError extends BadRequestError {}
