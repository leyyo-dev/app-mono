import { ErrorDef, UnauthorizedError } from '@leyyo/core';

/**
 * The metrics endpoint refused the call: `metricsAccess` said no (without the bearer token of
 * `INFRA_METRICS_TOKEN`, by default).
 */
@ErrorDef({
  message: 'The metrics require a valid bearer token',
  fqn: 'leyyo.infra.MetricsUnauthorizedError',
})
export class MetricsUnauthorizedError extends UnauthorizedError {}
