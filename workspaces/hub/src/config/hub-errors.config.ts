import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The settings of the errors area, read from `HUB_ERRORS_*`. */
@Config(FQN, { prefix: 'HUB_ERRORS' })
export class HubErrorsConfig {
  /**
   * `HUB_ERRORS_SHOULD_FETCH_ON_START`: take the errors the central application watches when the
   * pod starts (`errors.watched`), so a new pod tells of them too.
   */
  @Field('boolean')
  shouldFetchOnStart = true;
  /**
   * `HUB_ERRORS_CAN_WATCH`: whether the central application may name the errors it watches
   * through the hub; off by default, so its channel is not even listened to and the names are not
   * asked at start (decided 2026-11-15: a forged `{ "on": ["*"] }` would send every error up).
   */
  @Field('boolean')
  canWatch = false;
  /**
   * `HUB_ERRORS_MAX_WATCHED`: the names of errors watched at most (1000 by default); a name past it
   * is skipped with a warning, so the hub never grows the list without end and the check of a new
   * error class stays short.
   */
  @Field('leyyo.core.Integer')
  maxWatched = 1000;
  /**
   * `HUB_ERRORS_WINDOW_MS`: the window in which the errors of one name are folded into one message
   * (10 s by default). The first error of a name goes up at once; the others of its window are
   * counted, and when the window ends one message stands for them: the last of them with `count`
   * and `firstAt`. So a flood of one error (a database down at 1 000 requests a second) is two
   * messages per name and window, not one per error. `0` sends every error on its own.
   */
  @Field('leyyo.core.Integer')
  windowMs = 10_000;
  /**
   * `HUB_ERRORS_MAX_PER_SECOND`: the messages on `errors.raised` a pod sends at most per second,
   * over every name (20 by default). An error past it is not lost: it is counted in its name's
   * window and goes up with it. `0` sets no limit.
   */
  @Field('leyyo.core.Integer')
  maxPerSecond = 20;
  /**
   * `HUB_ERRORS_SIGNING_KEY`: the key the messages of this area are signed with, at least 32 bytes;
   * it replaces `HUB_SIGNING_KEY` of `@leyyo/core` for this area only, when another publisher than
   * the others sends them (`docs/hooks.md` of leyyo/common-mono, section 6.12). Without it the
   * area takes `HUB_SIGNING_KEY`.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  signingKey: string | undefined;
  /** `HUB_ERRORS_PREVIOUS_SIGNING_KEY`: the key before it, accepted while a rotation runs. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  previousSigningKey: string | undefined;
}
