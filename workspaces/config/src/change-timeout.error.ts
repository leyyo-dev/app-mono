import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A listener of a change while running did not settle within `CONFIG_CHANGES_HANDLER_TIMEOUT_MS`:
 * it is given up and the section is rolled back as for a failing listener; it is the cause of the
 * `ConfigChangeRolledBackError`.
 */
@ErrorDef(FQN, {
  message: 'A listener of {{section}} did not finish within {{timeoutMs}} ms',
})
export class ConfigChangeTimeoutError extends BaseError {}
