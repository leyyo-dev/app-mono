import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/** The config server could not be reached; the service runs on the values below it. */
@ErrorDef({
  message: 'The config server cannot be reached',
  fqn: 'leyyo.config.ConfigServerUnavailableError',
})
export class ConfigServerUnavailableError extends ServiceUnavailableError {}
