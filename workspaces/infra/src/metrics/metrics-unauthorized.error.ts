import { ErrorDef, UnauthorizedError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The metrics endpoint refused the call: `metricsAccess` said no (without the bearer token of
 * `INFRA_METRICS_TOKEN` by default, or the credentials of the application's own check).
 */
@ErrorDef(FQN, {
  message: 'The metrics require valid credentials',
})
export class MetricsUnauthorizedError extends UnauthorizedError {}
