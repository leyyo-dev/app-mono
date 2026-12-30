import { AsyncLocalStorage } from 'node:async_hooks';
import {
  asl,
  backgroundWork,
  config,
  getFqn,
  hub,
  hubSigning,
  logger,
  nameMatcher,
  setErrorWatcher,
  systemInfo,
  testResets,
  type BaseError,
  type HubArea,
  type PublicError,
  type StopWork,
} from '@leyyo/core';
import { hubData } from '../hub-data.ts';
import { HubErrorsConfig } from '../config/hub-errors.config.ts';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The errors the central application watches, sent down on `errors.watch-changed`: names to turn
 * on and to turn off. A name is an error's FQN (or its class name without one), a prefix ending
 * with `.*` (whole parts: `company.invoice.*`), or `*`.
 */
export interface ErrorWatch {
  /** The service it is for; every service without it. */
  readonly service?: string;
  /** The code of the environment it is for (`HUB_SERVICE_ENVIRONMENT`); every one without it. */
  readonly environment?: string;
  /** Raised by the central application with every change; an older one is skipped. */
  readonly version?: number;
  /** Names to tell of from now on; empty when it only turns some off. */
  readonly on?: readonly string[];
  /** Names no longer told of; empty when it only turns some on. */
  readonly off?: readonly string[];
}

/**
 * An error the application created, sent up on `errors.raised` while it is watched: the error as
 * it leaves the service (`PublicError` of `toPublicJSON`: its name, message, params and the items
 * of a `MultipleError`; its sensitive values never), with where and when it was made. Unlike the
 * body of an error answer (`ErrorResponse`), its message is in the service's own language, and
 * its fields follow the events of the platform (`correlationId`, `at`).
 */
export interface ErrorRaised extends PublicError {
  readonly service: string;
  readonly pod: string;
  /** The correlation id of the context it was created in. */
  readonly correlationId?: string;
  /**
   * When it was created, ISO 8601.
   * @see ISO 8601
   */
  readonly at: string;
  /**
   * Only on a message that stands for several errors of one name (`HUB_ERRORS_WINDOW_MS`): how
   * many errors of the name were created in the window and not sent on their own. The message
   * carries the last of them; `at` is when it was created.
   */
  readonly count?: number;
  /**
   * With `count`: when the first of the counted errors was created, ISO 8601.
   * @see ISO 8601
   */
  readonly firstAt?: string;
}

/** Tells the central application of the errors it watches (`docs/hooks.md`, section 6.8). */
export interface ErrorHub {
  /** The names watched now, in order. */
  readonly watched: readonly string[];
  /** Applies a change of the watched names, as the hub does. Only for tests. */
  $testApply(watch: ErrorWatch): void;
  /** Watches nothing again. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('ErrorHub'));

/** A watched name: an FQN or a name, `prefix.*`, or `*`. */
const NAME = /^(\*|[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*(\.\*)?)$/;

/**
 * The names with an open window at most; an error of another name past it goes up on its own
 * (within `HUB_ERRORS_MAX_PER_SECOND`) or is dropped and counted in a warning, so the windows
 * never grow without end. With `HUB_ERRORS_WINDOW_MS=0` an error past the limit per second is
 * dropped the same way.
 */
const MAX_WINDOWS = 1000;

/** The window of one name: until when it is open and the errors counted in it. */
interface ErrorWindow {
  /** When the window ends, in epoch ms. */
  until: number;
  /** The errors created in the window and not sent on their own. */
  count: number;
  /** The last of them, sent with the count when the window ends. */
  last?: ErrorRaised;
  /** When the first of them was created. */
  firstAt?: string;
}

class ErrorHubImpl implements ErrorHub {
  private readonly _names = new Set<string>();
  /**
   * Whether a class is watched, decided once per class until the names change; weak, so classes
   * made at run time never stay because of it.
   */
  private _byClass = new WeakMap<object, boolean>();
  /** The errors told of, and those made from them, so one error goes up once. */
  private readonly _told = new WeakSet<Error>();
  private _version = -1;
  /**
   * Set while an error is being told (the send and the work it starts), so an error the transport
   * creates is never heard again: it would be told, fail again and loop.
   */
  private readonly _sending = new AsyncLocalStorage<true>();
  /** The open windows per name (`HUB_ERRORS_WINDOW_MS`). */
  private readonly _windows = new Map<string, ErrorWindow>();
  /** Stops the loop that ends the windows; only while one is open. */
  private _stopLoop: StopWork | undefined;
  /** The second the sends are counted for, and how many went up in it. */
  private _second = 0;
  private _sentInSecond = 0;
  /** The errors dropped since the last warning, because every window was taken. */
  private _dropped = 0;
  /** Whether a failure of the watcher was logged already. */
  private _hasFailed = false;

  get watched(): readonly string[] {
    return [...this._names].sort();
  }

  /** Applies a change; `isWhole` replaces the names with its `on` (the state at start). */
  apply(data: unknown, isWhole: boolean): void {
    const watch = this._watchOf(data);
    if (watch === undefined) {
      log.warn('errors to watch with a wrong shape are skipped');
      return;
    }
    if (!hubData.isAddressed(watch, 'errors')) {
      return;
    }
    if (watch.version !== undefined) {
      if (watch.version <= this._version) {
        return;
      }
      this._version = watch.version;
    }
    // Written before it applies, through the audit logger no level set over the air reaches.
    hubData.audit.warn('error watch change from the hub', {
      isWhole,
      ...(watch.version === undefined ? {} : { version: watch.version }),
      on: watch.on ?? [],
      off: watch.off ?? [],
      ...(watch.service === undefined ? {} : { service: watch.service }),
    });
    hubData.applying(
      { action: 'error-watch.change', fields: [...(watch.on ?? []), ...(watch.off ?? [])] },
      () => {
        this._watch(watch, isWhole);
      },
    );
  }

  private _watch(watch: ErrorWatch, isWhole: boolean): void {
    if (isWhole) {
      this._names.clear();
    }
    for (const name of watch.off ?? []) {
      this._names.delete(name);
    }
    const maxWatched = config.get(HubErrorsConfig).maxWatched;
    let skipped = 0;
    for (const name of watch.on ?? []) {
      if (!NAME.test(name)) {
        log.warn('a name of an error to watch is skipped', { name });
      } else if (this._names.has(name) || this._names.size < maxWatched) {
        this._names.add(name);
      } else {
        skipped++;
      }
    }
    if (skipped > 0) {
      log.warn('the errors to watch are at their limit; names are skipped', {
        maxWatched,
        skipped,
      });
    }
    this._byClass = new WeakMap();
    // Nothing is checked while nothing is watched: an error costs one undefined check then.
    setErrorWatcher(
      this._names.size === 0
        ? undefined
        : (error) => {
            // Runs inside the constructor of every error: a failure here never replaces the error
            // being made, nor ends the process.
            try {
              this._hear(error);
            } catch (e) {
              this._failed(e);
            }
          },
    );
  }

  $testApply(watch: ErrorWatch): void {
    this.apply(watch, false);
  }

  $testReset(): void {
    this._names.clear();
    this._byClass = new WeakMap();
    this._version = -1;
    this._windows.clear();
    this._stopTimer();
    this._second = 0;
    this._sentInSecond = 0;
    this._dropped = 0;
    this._hasFailed = false;
    setErrorWatcher(undefined);
  }

  /** Logs a failure of the watcher once; the error being made goes on as it is. */
  private _failed(e: unknown): void {
    if (this._hasFailed) {
      return;
    }
    this._hasFailed = true;
    try {
      log.warn('a watched error could not be looked at', e);
    } catch {
      // Nothing is left to report on.
    }
  }

  private _hear(error: BaseError): void {
    // An error made while one is being told (by the transport, its library, its logger) is not
    // watched: telling it would feed the watcher with itself.
    if (this._sending.getStore() === true) {
      return;
    }
    const cls = error.constructor;
    let isWatched = this._byClass.get(cls);
    const name = getFqn(cls) ?? error.name;
    if (isWatched === undefined) {
      isWatched = this._isWatched(name);
      this._byClass.set(cls, isWatched);
    }
    if (!isWatched) {
      return;
    }
    // An error made from one told of already (`from`, `cast` over it) is the same error: it is
    // not told again, and what is made from it later is not either.
    this._told.add(error);
    if (error.$causes.some((c) => this._told.has(c))) {
      return;
    }
    const transport = hub.transportOf('errors');
    if (transport === undefined) {
      return;
    }
    const correlationId = asl.correlationId;
    const raised: ErrorRaised = {
      service: systemInfo.serviceName ?? 'unknown',
      pod: systemInfo.instance,
      ...error.toPublicJSON(),
      name,
      ...(correlationId === undefined ? {} : { correlationId }),
      at: new Date().toISOString(),
    };
    this._fold(name, raised);
  }

  /**
   * Sends an error now, or counts it in the window of its name (`HUB_ERRORS_WINDOW_MS`), or past
   * the limit per second (`HUB_ERRORS_MAX_PER_SECOND`).
   */
  private _fold(name: string, raised: ErrorRaised): void {
    const { windowMs } = config.get(HubErrorsConfig);
    const now = Date.now();
    const open = this._windows.get(name);
    if (open !== undefined) {
      this._count(open, raised);
      return;
    }
    if (windowMs <= 0 || this._windows.size >= MAX_WINDOWS) {
      if (this._canSend(now)) {
        this._send(name, raised);
      } else {
        this._dropped++;
      }
      return;
    }
    const window: ErrorWindow = { until: now + windowMs, count: 0 };
    this._windows.set(name, window);
    if (this._canSend(now)) {
      this._send(name, raised);
    } else {
      this._count(window, raised);
    }
    this._startTimer(windowMs);
  }

  /** Counts an error in a window, as its last one. */
  private _count(window: ErrorWindow, raised: ErrorRaised): void {
    window.count++;
    window.last = raised;
    window.firstAt ??= raised.at;
  }

  /** Whether one more message fits into the current second; counts it when it does. */
  private _canSend(now: number): boolean {
    const maxPerSecond = config.get(HubErrorsConfig).maxPerSecond;
    if (maxPerSecond <= 0) {
      return true;
    }
    const second = Math.floor(now / 1000);
    if (second !== this._second) {
      this._second = second;
      this._sentInSecond = 0;
      this._warnDropped();
    }
    if (this._sentInSecond >= maxPerSecond) {
      return false;
    }
    this._sentInSecond++;
    return true;
  }

  /**
   * Ends the windows whose time is up: one message for the errors counted in each; a window that
   * counted some opens again, so a flood that goes on is one message per window. A window whose
   * message does not fit into the second waits for the next tick.
   */
  private _endWindows(): void {
    const now = Date.now();
    const windowMs = config.get(HubErrorsConfig).windowMs;
    for (const [name, window] of this._windows) {
      if (window.until > now) {
        continue;
      }
      if (window.count === 0 || window.last === undefined) {
        this._windows.delete(name);
        continue;
      }
      if (!this._canSend(now)) {
        continue;
      }
      const { last, count, firstAt } = window;
      this._send(name, { ...last, count, ...(firstAt === undefined ? {} : { firstAt }) });
      this._windows.set(name, { until: now + Math.max(windowMs, 1), count: 0 });
    }
    this._warnDropped();
    if (this._windows.size === 0) {
      this._stopTimer();
    }
  }

  /** Writes one warning for the errors dropped since the last one. */
  private _warnDropped(): void {
    if (this._dropped > 0) {
      log.warn('watched errors were dropped: past the limit per second, no window left', {
        dropped: this._dropped,
        maxWindows: MAX_WINDOWS,
      });
      this._dropped = 0;
    }
  }

  /**
   * Starts the loop that ends the windows, unless it runs: on the timers of `backgroundWork`, so it
   * never keeps the process alive and runs at the next tick on an isolate.
   */
  private _startTimer(windowMs: number): void {
    this._stopLoop ??= backgroundWork.every(
      'leyyo.hub.ErrorHub.endWindows',
      Math.min(Math.max(windowMs, 1), 1000),
      () => {
        this._endWindows();
      },
    );
  }

  /** Stops the loop of the windows. */
  private _stopTimer(): void {
    this._stopLoop?.();
    this._stopLoop = undefined;
  }

  /** Sends one message on `errors.raised`; a failure is logged, never thrown. */
  private _send(name: string, raised: ErrorRaised): void {
    const transport = hub.transportOf('errors');
    if (transport === undefined) {
      return;
    }
    // Never in the way: the error goes on whether this is sent or not.
    const fail = (e: unknown): void => {
      log.warn('a watched error could not be told', e, { name });
    };
    try {
      // Signed with HUB_REPORT_KEY when it is set, as everything a service sends up.
      // Deferred: the stop waits for a report still going up before the shutdown hooks close the
      // transport.
      backgroundWork.defer(
        Promise.resolve(
          this._sending.run(true, () => hubSigning.sendReport(transport, 'errors.raised', raised)),
        ).catch(fail),
      );
    } catch (e) {
      fail(e);
    }
  }

  /** Whether a name is watched (`nameMatcher`): the name, a `prefix.*` over whole parts, `*`. */
  private _isWatched(name: string): boolean {
    return nameMatcher.matchesAny(this._names, name);
  }

  /** The watch, when it has the shape of one; `undefined` otherwise (it comes from outside). */
  private _watchOf(data: unknown): ErrorWatch | undefined {
    const value = hubData.recordOf(data);
    const isList = (list: unknown): boolean =>
      list === undefined || (Array.isArray(list) && list.every((i) => typeof i === 'string'));
    return value !== undefined &&
      isList(value['on']) &&
      isList(value['off']) &&
      hubData.hasTexts(value, ['service', 'environment']) &&
      (value['version'] === undefined || isVersion(value['version']))
      ? value
      : undefined;
  }
}

/** A version of the hub's messages: a whole number from 0, as `hubData.isVersioned` takes (app-9). */
const isVersion = (value: unknown): boolean =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const errorHubImpl = new ErrorHubImpl();

/** Tells the central application of the errors it watches (`docs/hooks.md`, section 6.8). */
export const errorHub: ErrorHub = errorHubImpl;

/** Whether the central application may name the errors to watch (`HUB_ERRORS_CAN_WATCH`). */
const isOn = (): boolean => config.get(HubErrorsConfig).canWatch;

/**
 * The area of the errors on the hub: the central application names the errors it wants to hear
 * of (to send a message, open a ticket, ...), and the service tells of each one it creates. Off
 * by default (`HUB_ERRORS_CAN_WATCH`).
 */
const errorsAreaOf: HubArea = {
  name: 'errors',
  channels: [
    {
      channel: 'errors.watch-changed',
      mode: 'broadcast',
      isOn,
      apply: (data) => {
        errorHubImpl.apply(data, false);
      },
    },
  ],
  resync: {
    channel: 'errors.watched',
    isOn: () => isOn() && config.get(HubErrorsConfig).shouldFetchOnStart,
    request: () => hubData.request(),
    apply: (answer) => {
      errorHubImpl.apply(answer, true);
    },
  },
};

/** The area of the errors on the hub, with the keys of `HUB_ERRORS_SIGNING_KEY`. */
export const errorsArea: HubArea = hubData.withKeys(errorsAreaOf, HubErrorsConfig);

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.hub.error-hub', () => {
  errorHub.$testReset();
});
