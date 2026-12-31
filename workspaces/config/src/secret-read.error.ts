import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A secret store could not give a secret (it cannot be reached, refuses the call or has no such
 * secret); its own error is the cause. Values never appear.
 */
@ErrorDef(FQN, {
  message: 'Secret {{secretName}} of {{store}} cannot be read',
})
export class SecretReadError extends ServiceUnavailableError {}
