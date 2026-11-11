import { BaseError, ErrorDef } from '@leyyo/core';

/**
 * A change while running was valid, but a listener failed while it was applied: the section got
 * its values back and the listeners that had run were told again. The listener's error is the
 * cause.
 */
@ErrorDef({
  message: 'Change of {{section}} was rolled back: a listener failed',
  fqn: 'leyyo.config.ConfigChangeRolledBackError',
})
export class ConfigChangeRolledBackError extends BaseError {}
