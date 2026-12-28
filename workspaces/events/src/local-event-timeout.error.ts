import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A listener of a local event did not finish within its time (`LOCAL_EVENT_TIMEOUT_MS`, or the
 * `timeoutMs` of `emit`): `emit` stops waiting for it and logs this error; the listener is not
 * stopped and may still finish later.
 */
@ErrorDef(FQN, {
  message: 'A listener of {{event}} did not finish within {{timeoutMs}} ms',
})
export class LocalEventTimeoutError extends BaseError {}
