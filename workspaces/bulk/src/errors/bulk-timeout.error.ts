import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A bulk entry not answered within `BULK_TIMEOUT_MS` of the bulk request. Params `{ timeoutMs }`. */
@ErrorDef(FQN, {
  message: 'The bulk request ran out of its {{timeoutMs}} ms before this entry was answered',
})
export class BulkTimeoutError extends GatewayTimeoutError {}
