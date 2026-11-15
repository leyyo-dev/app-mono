import { AsyncLocalStorage } from 'node:async_hooks';
import {
  asl,
  config,
  getFqn,
  hub,
  hubSigning,
  logger,
  setErrorWatcher,
  systemInfo,
  testResets,
  type BaseError,
  type HubArea,
  type PublicError,
} from '@leyyo/core';
import { hubData } from '../hub-data.ts';
import { HubErrorsConfig } from '../config/hub-errors.config.ts';

/**
 * The errors the central application watches, sent down on `errors.watch-changed`: names to turn
 * on and to turn off. A name is an error's FQN (or its class name without one), a prefix ending
 * with `.*` (whole parts: `company.invoice.*`), or `*`.
 */
export interface ErrorWatch {
  /** The service it is for; every service without it. */
  readonly service?: string;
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

const log = logger.named('leyyo.hub.ErrorHub');

/** A watched name: an FQN or a name, `prefix.*`, or `*`. */
const NAME = /^(\*|[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*(\.\*)?)$/;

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
    if (watch.service !== undefined && watch.service !== systemInfo.serviceName) {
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
            this._hear(error);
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
    setErrorWatcher(undefined);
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
      pod: systemInfo.hostname,
      ...error.toPublicJSON(),
      name,
      ...(correlationId === undefined ? {} : { correlationId }),
      at: new Date().toISOString(),
    };
    // Never in the way: the error goes on whether this is sent or not.
    const fail = (e: unknown): void => {
      log.warn('a watched error could not be told', { name, cause: e });
    };
    try {
      // Signed with HUB_REPORT_KEY when it is set, as everything a service sends up.
      this._sending
        .run(true, () =>
          transport.send('errors.raised', hubSigning.signReport('errors.raised', raised)),
        )
        .catch(fail);
    } catch (e) {
      fail(e);
    }
  }

  /** Whether a name is watched: the name itself, a `prefix.*` over whole parts, or `*`. */
  private _isWatched(name: string): boolean {
    for (const watched of this._names) {
      if (watched === '*' || watched === name) {
        return true;
      }
      if (watched.endsWith('.*') && name.startsWith(watched.slice(0, -1))) {
        return true;
      }
    }
    return false;
  }

  /** The watch, when it has the shape of one; `undefined` otherwise (it comes from outside). */
  private _watchOf(data: unknown): ErrorWatch | undefined {
    const value = hubData.recordOf(data);
    const isList = (list: unknown): boolean =>
      list === undefined || (Array.isArray(list) && list.every((i) => typeof i === 'string'));
    return value !== undefined &&
      isList(value['on']) &&
      isList(value['off']) &&
      hubData.hasTexts(value, ['service']) &&
      (value['version'] === undefined || typeof value['version'] === 'number')
      ? value
      : undefined;
  }
}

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
