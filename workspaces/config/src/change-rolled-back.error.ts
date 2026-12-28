import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A change while running was valid, but a listener failed while it was applied: the section got
 * its values back and the listeners that had run were told again. The listener's error is the
 * cause.
 */
@ErrorDef(FQN, {
  message: 'Change of {{section}} was rolled back: a listener failed',
})
export class ConfigChangeRolledBackError extends BaseError {}
