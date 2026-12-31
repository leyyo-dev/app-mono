import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A secret store did not answer within the `timeoutMs` of the store, the tries of its client
 * included; the read is given up and its call is cancelled. It is the cause of the
 * `SecretReadError` of `secretSources`. Values never appear.
 */
@ErrorDef(FQN, {
  message: 'Secret {{secretName}} of {{store}} was not read within {{timeoutMs}} ms',
})
export class SecretTimeoutError extends GatewayTimeoutError {}
