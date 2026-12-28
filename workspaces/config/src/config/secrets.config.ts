import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** How often the secret sources look for a rotation by default (`CONFIG_SECRETS_REFRESH_MS`). */
export const DEFAULT_SECRETS_REFRESH_MS = 300_000;

/** The settings of the secret sources (`secretSources`), read from `CONFIG_SECRETS_*`. */
@Config(FQN, { prefix: 'CONFIG_SECRETS' })
export class SecretSourcesConfig {
  /**
   * `CONFIG_SECRETS_REFRESH_MS`: how often every secret of the sources is read again, so a rotated
   * secret reaches its field while running (5 minutes by default); `0` reads them only at the
   * start (a rotation then comes through `secretSources.refresh()`, e.g. from a webhook).
   */
  @Field('leyyo.core.Integer')
  refreshMs = DEFAULT_SECRETS_REFRESH_MS;
}
