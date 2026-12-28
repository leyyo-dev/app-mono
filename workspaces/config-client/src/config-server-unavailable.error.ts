import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** The config server could not be reached; the service runs on the values below it. */
@ErrorDef(FQN, {
  message: 'The config server cannot be reached',
})
export class ConfigServerUnavailableError extends ServiceUnavailableError {}
