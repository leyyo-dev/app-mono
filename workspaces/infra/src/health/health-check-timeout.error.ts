import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A health check did not finish within its time limit; its component is `DOWN`. */
@ErrorDef(FQN, {
  message: 'Health check {{name}} did not finish within {{timeoutMs}} ms',
})
export class HealthCheckTimeoutError extends BaseError {}
