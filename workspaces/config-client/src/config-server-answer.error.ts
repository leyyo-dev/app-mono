import { BadGatewayError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The config server answered something that is not the values of a service
 * (`ConfigServerValues` of `@leyyo/app-types`): a runtime failure of the server or of what stands
 * in front of it, so the service keeps the values below it and tries again, as when it is down.
 */
@ErrorDef(FQN, {
  message: 'The config server answered something that is not the values of {{service}}',
})
export class ConfigServerAnswerError extends BadGatewayError {}
