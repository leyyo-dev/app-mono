import { ErrorDef, UnauthorizedError } from '@leyyo/core';

/** The metrics endpoint was called without the bearer token of `INFRA_METRICS_TOKEN`. */
@ErrorDef({
  message: 'The metrics require a valid bearer token',
  fqn: 'leyyo.infra.MetricsUnauthorizedError',
})
export class MetricsUnauthorizedError extends UnauthorizedError {}
