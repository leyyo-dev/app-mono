import { auditSignal, config, logger, systemInfo, type HubArea, type Logger } from '@leyyo/core';
import { HubServiceConfig } from './config/hub-service.config.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('HubData'));

/** Whom a change of the central application is for. */
interface AddressedData {
  /** The service it is for; every service without it. */
  readonly service?: string;
  /** The code of the environment it is for (`HUB_SERVICE_ENVIRONMENT`); every one without it. */
  readonly environment?: string;
}

/** What a change of the central application names: whom it is for and its version. */
export interface VersionedData extends AddressedData {
  /**
   * Raised by the central application with every change: a whole number from 0 up to
   * `Number.MAX_SAFE_INTEGER`; an older one is skipped.
   */
  readonly version: number;
}

/** What a change of the hub is, for an audit trail: names only, never a value. */
interface HubChange {
  /** `config.change`. */
  readonly action: string;
  /** The names of what it changes. */
  readonly fields: readonly string[];
  /** Who changed it in the central application, when the message says. */
  readonly user?: string | undefined;
  readonly reason?: string | undefined;
}

/** The fields of an area's config section that hold its own signing keys. */
interface AreaSigningKeys {
  readonly signingKey: string | undefined;
  readonly previousSigningKey: string | undefined;
}

/**
 * What the areas of this package share about the data of the hub: it comes from outside, so every
 * field is checked whatever the type says, and a change is for this service or for every service.
 */
export interface HubData {
  /** The code of this deployment (`HUB_SERVICE_ENVIRONMENT`); `undefined` when it is not set. */
  readonly environment: string | undefined;
  /** The request of a resync: this service and environment (when they have a name) and `extra`. */
  request(extra?: Readonly<Record<string, unknown>>): Record<string, unknown>;
  /** `data` as a record of fields; `undefined` when it is not an object (an array is not one). */
  recordOf(data: unknown): Readonly<Record<string, unknown>> | undefined;
  /** Whether every one of `fields` of `value` is missing or a text. */
  hasTexts(value: Readonly<Record<string, unknown>>, fields: readonly string[]): boolean;
  /**
   * Whether `value` has a `version` that is a safe whole number, 0 or more, and, when given, a
   * text `service` and `environment`. `Infinity`, `NaN` or `1e308` would stay the version applied last and block
   * every later change of the area until the pod restarts.
   */
  isVersioned(value: Readonly<Record<string, unknown>>): boolean;
  /**
   * Whether the data is for this service and this environment. Data that names an environment is
   * skipped with a warning while `HUB_SERVICE_ENVIRONMENT` is not set: a change meant for a test
   * environment must not reach a production pod that does not know where it runs.
   */
  isAddressed(data: AddressedData, area: string): boolean;
  /**
   * Whether the data is addressed to this pod (`isAddressed`) and newer than the version `applied` last. An older one
   * is skipped and logged at warn with the `area`; the same one (delivered again) only skipped.
   */
  isForMe(data: VersionedData, applied: number, area: string): boolean;
  /**
   * The logger of the audit lines of the hub's changes, `leyyo.audit.hub` tagged `audit`: a change
   * is written there at `warn` before it applies, and the over-the-air level rules never reach
   * loggers under `leyyo.audit` (`AUDIT_LOGGER` of `@leyyo/log-levels`), so a change cannot hide
   * itself.
   */
  readonly audit: Logger;
  /**
   * Applies a change of the hub with `work` and tells an audit trail (`auditSignal`) that it was
   * applied, or the error it ended with.
   */
  applying<T>(change: HubChange, work: () => T): T;
  /**
   * `area` with the keys of its own section (`HUB_<AREA>_SIGNING_KEY`), which the hub of
   * `@leyyo/core` checks its messages with instead of `HUB_SIGNING_KEY` (`HubArea.signingKeys`,
   * `docs/hooks.md` of leyyo/common-mono, section 6.12); an older core ignores them.
   */
  withKeys(area: HubArea, section: new () => AreaSigningKeys): HubArea;
}

class HubDataImpl implements HubData {
  readonly audit: Logger = logger.named('leyyo.audit.hub').tagged('audit');

  get environment(): string | undefined {
    const code = config.isLoaded ? config.get(HubServiceConfig).environment : undefined;
    return code === '' ? undefined : code;
  }

  applying<T>(change: HubChange, work: () => T): T {
    const { action, fields, user, reason } = change;
    const tell = (failure?: { readonly error: unknown }): void => {
      auditSignal.report({
        action,
        kind: 'configure',
        fields,
        ...(user === undefined ? {} : { user }),
        ...(reason === undefined ? {} : { reason }),
        ...failure,
      });
    };
    const fail = (error: unknown): never => {
      tell({ error });
      throw error;
    };
    let result: T;
    try {
      result = work();
    } catch (e) {
      return fail(e);
    }
    if (result instanceof Promise) {
      return result.then((value: unknown) => {
        tell();
        return value;
      }, fail) as T;
    }
    tell();
    return result;
  }

  withKeys(area: HubArea, section: new () => AreaSigningKeys): HubArea {
    return Object.assign(area, {
      signingKeys: (): { current: string; previous?: string } | undefined => {
        const own = config.isLoaded ? config.get(section) : undefined;
        if (own?.signingKey === undefined || own.signingKey === '') {
          return undefined;
        }
        return {
          current: own.signingKey,
          ...(own.previousSigningKey === undefined ? {} : { previous: own.previousSigningKey }),
        };
      },
    });
  }

  request(extra: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
    return {
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      ...(this.environment === undefined ? {} : { environment: this.environment }),
      ...extra,
    };
  }

  recordOf(data: unknown): Readonly<Record<string, unknown>> | undefined {
    return typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Readonly<Record<string, unknown>>)
      : undefined;
  }

  hasTexts(value: Readonly<Record<string, unknown>>, fields: readonly string[]): boolean {
    return fields.every((f) => value[f] === undefined || typeof value[f] === 'string');
  }

  isVersioned(value: Readonly<Record<string, unknown>>): boolean {
    const version = value['version'];
    return (
      typeof version === 'number' &&
      Number.isSafeInteger(version) &&
      version >= 0 &&
      this.hasTexts(value, ['service', 'environment'])
    );
  }

  isAddressed(data: AddressedData, area: string): boolean {
    if (data.service !== undefined && data.service !== systemInfo.serviceName) {
      return false;
    }
    if (data.environment !== undefined && this.environment === undefined) {
      log.warn(
        'a change of the hub for one environment is skipped: this pod has no code of its own',
        {
          area,
          environment: data.environment,
          fix: 'Set HUB_SERVICE_ENVIRONMENT in the deployment to the code the central application uses.',
        },
      );
    }
    return data.environment === undefined || data.environment === this.environment;
  }

  isForMe(data: VersionedData, applied: number, area: string): boolean {
    if (!this.isAddressed(data, area)) {
      return false;
    }
    if (data.version < applied) {
      // Skipped, never applied: no field of the hub's messages says that a change is the whole
      // state, so an older version may be a message delivered late, and applying it would undo
      // newer changes. A central application that restarts with a lower counter is followed again
      // when a pod starts: its resync takes the whole state while nothing is applied (-1). Until
      // then this warning shows the gap.
      log.warn('an older version of the hub is skipped', { area, version: data.version, applied });
    }
    return data.version > applied;
  }
}

/** The shared reading of hub data (not exported from the package). */
export const hubData: HubData = new HubDataImpl();
