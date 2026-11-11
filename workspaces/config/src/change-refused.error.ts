import { BaseError, ErrorDef } from '@leyyo/core';

/**
 * A change while running was refused because its data is wrong: an unknown section or key, or
 * values that do not fit the section (types, rules, `validate`). Nothing of the section changed.
 * Values never appear.
 */
@ErrorDef({
  message: 'Change of {{section}} was refused: {{reason}}',
  status: 422,
  group: 'validation',
  fqn: 'leyyo.config.ConfigChangeRefusedError',
})
export class ConfigChangeRefusedError extends BaseError {}
