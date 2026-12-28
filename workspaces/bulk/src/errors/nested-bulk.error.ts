import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A bulk entry that calls the bulk endpoint itself; a bulk never runs another. Params `{ path }`. */
@ErrorDef(FQN, {
  message: 'A bulk entry cannot call the bulk endpoint',
})
export class NestedBulkError extends BadRequestError {}
