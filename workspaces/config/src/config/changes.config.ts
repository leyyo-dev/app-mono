import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The time a listener of a change may take by default (`CONFIG_CHANGES_HANDLER_TIMEOUT_MS`). */
export const DEFAULT_HANDLER_TIMEOUT_MS = 30_000;

/** The settings of changes while running (config and settings), read from `CONFIG_CHANGES_*`. */
@Config(FQN, { prefix: 'CONFIG_CHANGES' })
export class ConfigChangesConfig {
  /**
   * `CONFIG_CHANGES_HANDLER_TIMEOUT_MS`: how long one listener (`onChange`, `@OnConfigChange`)
   * may take for one change. One that takes longer is given up and the section rolled back, so a
   * listener that never settles cannot hold the later changes of its section.
   */
  @Field('leyyo.core.Integer')
  handlerTimeoutMs = DEFAULT_HANDLER_TIMEOUT_MS;
}
