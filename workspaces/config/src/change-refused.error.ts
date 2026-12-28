import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A change while running was refused because its data is wrong: an unknown section or key, or
 * values that do not fit the section (types, rules, `validate`). Nothing of the section changed.
 * Values never appear.
 */
@ErrorDef(FQN, {
  message: 'Change of {{section}} was refused: {{reason}}',
  status: 422,
  group: 'validation',
})
export class ConfigChangeRefusedError extends BaseError {}
