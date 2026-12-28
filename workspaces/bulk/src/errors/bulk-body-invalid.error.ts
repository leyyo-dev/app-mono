import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The body of a bulk request is not entries by key; params `{ field }` or `{ key, field }`. */
@ErrorDef(FQN, {
  message: 'The bulk request is not valid: {{field}}',
})
export class BulkBodyInvalidError extends BadRequestError {}
