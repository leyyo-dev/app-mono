import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The settings of the messaging area, read from `HUB_MESSAGING_*`. */
@Config(FQN, { prefix: 'HUB_MESSAGING' })
export class HubMessagingConfig {
  /**
   * `HUB_MESSAGING_COMMANDS`: the messaging areas whose readers take the commands of the hub
   * (`broker;queue`); none by default (`docs/hooks.md` of leyyo/common-mono, section 7.4).
   */
  @Field('List<leyyo.core.PlainText>')
  commands: string[] = [];
}
