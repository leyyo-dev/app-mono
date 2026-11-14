import { ErrorDef, UnauthorizedError } from '@leyyo/core';

/**
 * The metrics endpoint refused the call: `metricsAccess` said no (without the bearer token of
 * `INFRA_METRICS_TOKEN` by default, or the credentials of the application's own check).
 */
@ErrorDef({
  message: 'The metrics require valid credentials',
  fqn: 'leyyo.infra.MetricsUnauthorizedError',
})
export class MetricsUnauthorizedError extends UnauthorizedError {}
