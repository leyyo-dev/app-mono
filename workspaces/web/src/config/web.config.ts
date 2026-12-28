import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Settings of the files at the root of the host (`WEB_*`). Every value has a default; only the
 * security contact is per organization.
 */
@Config(FQN, { prefix: 'WEB' })
export class WebConfig {
  /**
   * `max-age` of the `Cache-Control` of every file, in seconds (`WEB_MAX_AGE_SECONDS`); five
   * minutes by default, like the static files of `@leyyo/server`.
   */
  @Field('leyyo.core.Integer')
  maxAgeSeconds = 300;
  /**
   * Where security problems are reported (`WEB_SECURITY_CONTACT`): a `mailto:`, `https:` or
   * `tel:` URI, several separated by commas; a bare e-mail address gets `mailto:`. Unset, there
   * is no `/.well-known/security.txt` unless the application ships its own.
   * @see RFC 9116
   */
  @Field('leyyo.core.PlainText | undefined')
  securityContact: string | undefined;
  /** The page of the disclosure policy, `Policy` of security.txt (`WEB_SECURITY_POLICY`). */
  @Field('leyyo.core.PlainText | undefined')
  securityPolicy: string | undefined;
  /**
   * How many days after today `Expires` of security.txt lies (`WEB_SECURITY_EXPIRES_DAYS`); RFC
   * 9116 asks for less than a year.
   */
  @Field('leyyo.core.Integer')
  securityExpiresDays = 180;
  /**
   * Serves `/llms-full.txt` too (`WEB_LLMS_FULL`): `llms.txt` with the text of the API documents
   * that are served. Off by default.
   */
  @Field('boolean')
  llmsFull = false;
}
