import { randomUUID } from 'node:crypto';
import {
  AUTH_CLAIMS,
  callScope,
  config,
  DeveloperError,
  knownPii,
  logger,
  transform,
} from '@leyyo/core';
import { localEvents, type LocalEvent } from '@leyyo/app-events';
import { AnalyticsConfig } from './config/analytics.config.ts';
import { FQN } from './leyyo/namespace.ts';

/** One event as a sink gets it; personal data already left out. */
export interface AnalyticsEvent {
  /** A UUID of the event, so a sink that is sent it twice counts it once. */
  readonly id: string;
  /** The name of the local event: `orders.order-placed`. */
  readonly name: string;
  /** The user the event belongs to. */
  readonly userId: string;
  readonly at: Date;
  /** The data of the event, without personal data and secrets. */
  readonly properties: Readonly<Record<string, unknown>>;
}

/** A product analytics service: PostHog, Segment, Mixpanel, Amplitude, or a memory one in tests. */
export interface AnalyticsSink {
  /** The name of the sink, unique among the sinks: in logs (`posthog`, `segment`). */
  readonly name: string;
  /**
   * Sends a batch of events.
   * @throws {unknown} whatever the service answers; the batch is kept and sent again later.
   */
  send(events: readonly AnalyticsEvent[]): Promise<void>;
}

/** Options of `analytics.use(...)`. */
export interface AnalyticsOptions {
  readonly sink: AnalyticsSink;
  /**
   * The local events sent to the sink: events (`defineLocalEvent`) or patterns over their names
   * (`orders.*`, `orders.**`). Only these leave the process.
   */
  readonly events: readonly (LocalEvent<unknown> | string)[];
  /**
   * The user of an event; the `sub` claim of the call (`AUTH_CLAIMS`) by default. An event without
   * a user is not sent: product analytics counts users, and an anonymous id made up per event would
   * count each event as a user.
   */
  readonly userOf?: (data: unknown, name: string) => string | undefined;
  /** The properties of an event; its data by default (an object; anything else gives none). */
  readonly propertiesOf?: (data: unknown, name: string) => unknown;
  /**
   * Names of properties never sent, at any depth, case ignored (`['nickname']`); on top of what is
   * left out anyway (see `analytics`).
   */
  readonly omit?: readonly string[];
  /**
   * Names sent although they are left out by default for what they usually hold (`email`,
   * `password`, `address`, `card`, ...), for an event where the name means something else
   * (`['card']` of a card game).
   */
  readonly keep?: readonly string[];
}

/**
 * Product analytics: chosen local events, with the user of the call, sent in batches to a sink.
 * Personal data never leaves: fields marked `@Pii` or `@Secret` (and any field whose value the log
 * form of the data changes), values seen as personal data in the call (`knownPii`), names that
 * usually hold personal or secret data (`email`, `password`, `card`; a plain object has no marks)
 * and the names of `omit` are left out, at any depth. An event whose user is an e-mail address or
 * known personal data is not sent, unless `userOf` gave it.
 */
export interface Analytics {
  /**
   * Sends the chosen events to a sink from now on; `AnalyticsHost` sends the batches.
   * @throws {DeveloperError} `leyyo.analytics.invalid-options` for no events or an empty sink name,
   * `leyyo.analytics.duplicate-sink` for a sink name used twice.
   */
  use(options: AnalyticsOptions): void;
  /**
   * Sends what waits now, batch by batch; a batch that fails stays and is tried again later
   * (logged as `analytics events not sent`). Never rejects.
   */
  flush(): Promise<void>;
  /** The events that wait, over every sink. */
  readonly pending: number;
  /** Forgets the sinks and their events and stops listening. Only for tests. */
  $testReset(): void;
}

/** A sink and the events that wait for it. */
interface SinkEntry {
  readonly options: AnalyticsOptions;
  readonly omit: ReadonlySet<string>;
  readonly queue: AnalyticsEvent[];
  readonly stop: () => void;
  /** Whether an event with personal data as its user was reported; once per sink. */
  hasWarnedUser: boolean;
  sending: Promise<void> | undefined;
}

const log = logger.named(FQN.of('Analytics'));

/**
 * Names that usually hold personal or secret data, in the form of `nameKey`. `name` alone is not
 * one of them: in an event it is mostly the name of a product or a plan.
 */
const SENSITIVE_NAMES = [
  ...['email', 'emailaddress', 'mail', 'phone', 'phonenumber', 'mobile', 'mobilephone', 'gsm'],
  ...['firstname', 'lastname', 'fullname', 'surname', 'birthdate', 'dateofbirth', 'birthday'],
  ...['address', 'addressline', 'street', 'ip', 'ipaddress', 'ssn', 'nationalid', 'identitynumber'],
  ...['tckn', 'passport', 'passportnumber', 'password', 'passwd', 'pwd', 'passcode', 'pin', 'otp'],
  ...['secret', 'clientsecret', 'token', 'accesstoken', 'refreshtoken', 'idtoken', 'apikey'],
  ...['authorization', 'cookie', 'privatekey', 'iban', 'accountnumber', 'card', 'cardnumber'],
  ...['creditcard', 'creditcardnumber', 'cvv', 'cvc'],
];

/** An e-mail address, as a user id sometimes is. */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** A property name to compare: `Card_Number`, `card-number` and `cardNumber` are the same. */
const nameKey = (name: string): string => name.toLowerCase().replaceAll(/[_-]/g, '');

/** A value of the properties that is left out. */
const LEFT_OUT = Symbol('left-out');

class AnalyticsImpl implements Analytics {
  private _entries: SinkEntry[] = [];

  get pending(): number {
    return this._entries.reduce((sum, e) => sum + e.queue.length, 0);
  }

  use(options: AnalyticsOptions): void {
    const name = options.sink.name;
    if (name.trim() === '' || options.events.length === 0) {
      throw new DeveloperError(
        'leyyo.analytics.invalid-options',
        'Analytics needs a named sink and the events it sends',
        {
          sink: name,
          hint: 'Only the events named leave the process, so the list is never empty.',
          fix: "analytics.use({ sink: new PostHogSink({ client: 'posthog', apiKey }), events: [ORDER_PLACED, 'orders.**'] });",
        },
      );
    }
    if (this._entries.some((e) => e.options.sink.name === name)) {
      throw new DeveloperError('leyyo.analytics.duplicate-sink', 'A sink name is used once', {
        sink: name,
        hint: 'The name tells the sinks apart in logs.',
        fix: "Give the second sink its own name: new PostHogSink({ client, apiKey, name: 'posthog-eu' }).",
      });
    }
    const stops: (() => void)[] = [];
    const entry: SinkEntry = {
      options,
      omit: this._omitOf(options),
      hasWarnedUser: false,
      queue: [],
      stop: () => {
        for (const stop of stops) {
          stop();
        }
      },
      sending: undefined,
    };
    for (const event of options.events) {
      const pattern = typeof event === 'string' ? event : event.name;
      stops.push(
        localEvents.on(pattern, (data, eventName) => {
          this._take(entry, data, eventName);
        }),
      );
    }
    this._entries = [...this._entries, entry];
  }

  async flush(): Promise<void> {
    await Promise.all(this._entries.map((e) => this._flushEntry(e)));
  }

  $testReset(): void {
    for (const entry of this._entries) {
      entry.stop();
    }
    this._entries = [];
  }

  /** Puts an event of the call into the queue of the sink; a full batch is sent at once. */
  private _take(entry: SinkEntry, data: unknown, name: string): void {
    const given = entry.options.userOf?.(data, name);
    const userId = given ?? this._userOfCall();
    if (userId === undefined || userId === '') {
      log.debug('analytics event without a user skipped', { sink: entry.options.sink.name, name });
      return;
    }
    if (given === undefined && (EMAIL.test(userId) || knownPii.has(userId))) {
      if (!entry.hasWarnedUser) {
        entry.hasWarnedUser = true;
        log.warn('analytics events whose user is personal data are not sent; give userOf', {
          sink: entry.options.sink.name,
          name,
        });
      }
      return;
    }
    const raw = entry.options.propertiesOf?.(data, name) ?? data;
    const properties = this._clean(raw, entry.omit);
    entry.queue.push({
      id: randomUUID(),
      name,
      userId,
      at: new Date(),
      properties:
        typeof properties === 'object' && properties !== null && !Array.isArray(properties)
          ? (properties as Record<string, unknown>)
          : {},
    });
    const settings = this._settings();
    const dropped = entry.queue.length - Math.max(1, settings.maxQueue);
    if (dropped > 0) {
      entry.queue.splice(0, dropped);
      log.warn('analytics events dropped', { sink: entry.options.sink.name, dropped });
    }
    if (entry.queue.length >= settings.batchSize) {
      void this._flushEntry(entry);
    }
  }

  /** The names left out for a sink, in the form of `nameKey`. */
  private _omitOf(options: AnalyticsOptions): ReadonlySet<string> {
    const kept = new Set((options.keep ?? []).map(nameKey));
    return new Set([
      ...SENSITIVE_NAMES.filter((n) => !kept.has(n)),
      ...(options.omit ?? []).map(nameKey),
    ]);
  }

  /** The `sub` claim of the call, when it is a text. */
  private _userOfCall(): string | undefined {
    const sub = callScope()?.find(AUTH_CLAIMS)?.['sub'];
    return typeof sub === 'string' ? sub : undefined;
  }

  /**
   * The data without personal data: a field the log form changes or drops (`@Pii`, `@Secret`,
   * `@Exclude`, a masked type), a value known as personal data in the call and a name of `omit`
   * are left out, at any depth. Dates become ISO texts; functions and symbols are left out.
   */
  private _clean(data: unknown, omit: ReadonlySet<string>): unknown {
    const cleaned = this._strip(data, transform(data, 'log'), omit);
    return cleaned === LEFT_OUT ? undefined : cleaned;
  }

  private _strip(value: unknown, logged: unknown, omit: ReadonlySet<string>): unknown {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? LEFT_OUT : value.toISOString();
    }
    if (Array.isArray(value)) {
      const items = Array.isArray(logged) ? logged : [];
      return value
        .map((v, index) => this._strip(v, items[index], omit))
        .filter((v) => v !== LEFT_OUT);
    }
    if (typeof value === 'object' && value !== null) {
      if (typeof logged !== 'object' || logged === null) {
        return LEFT_OUT;
      }
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        if (omit.has(nameKey(key)) || !Object.hasOwn(logged, key)) {
          continue;
        }
        const cleaned = this._strip(item, (logged as Record<string, unknown>)[key], omit);
        if (cleaned !== LEFT_OUT) {
          result[key] = cleaned;
        }
      }
      return result;
    }
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      return LEFT_OUT;
    }
    if (!Object.is(value, logged) || (typeof value === 'string' && knownPii.has(value))) {
      return LEFT_OUT;
    }
    return value;
  }

  /** Sends the queue of a sink, batch by batch; one send at a time per sink. */
  private _flushEntry(entry: SinkEntry): Promise<void> {
    entry.sending ??= this._send(entry).finally(() => {
      entry.sending = undefined;
    });
    return entry.sending;
  }

  private async _send(entry: SinkEntry): Promise<void> {
    const size = Math.max(1, this._settings().batchSize);
    while (entry.queue.length > 0) {
      const batch = entry.queue.slice(0, size);
      try {
        await entry.options.sink.send(batch);
      } catch (e) {
        log.warn('analytics events not sent', e, {
          sink: entry.options.sink.name,
          events: batch.length,
        });
        return;
      }
      entry.queue.splice(0, batch.length);
    }
  }

  private _settings(): AnalyticsConfig {
    return config.isLoaded ? config.get(AnalyticsConfig) : new AnalyticsConfig();
  }
}

/**
 * Product analytics: `analytics.use({ sink, events })`, with `AnalyticsHost` in the container to
 * send the batches while running and the last ones at shutdown.
 */
export const analytics: Analytics = new AnalyticsImpl();
