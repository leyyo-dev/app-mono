import { BaseError, ErrorDef } from '@leyyo/core';

/** A health check did not finish within its time limit; its component is `DOWN`. */
@ErrorDef({
  message: 'Health check {{name}} did not finish within {{timeoutMs}} ms',
  fqn: 'leyyo.infra.HealthCheckTimeoutError',
})
export class HealthCheckTimeoutError extends BaseError {}
