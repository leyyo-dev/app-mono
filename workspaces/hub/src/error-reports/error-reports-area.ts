import { config, logger, type HubArea } from '@leyyo/core';
import { hubData, type VersionedData } from '../hub-data.ts';
import { HubErrorReportsConfig } from '../config/hub-error-reports.config.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('ErrorReportsArea'));

/**
 * The names of the errors reported beside the mandatory ones: an error's FQN (or its class name
 * without one), a prefix ending with `.*` over whole parts (`company.invoice.*`), or `*`; the most
 * specific name an error matches decides, an exclusion winning over an inclusion of the same name
 * (the rule of the logger levels, `LOG_LEVELS_RULES`).
 */
export interface ErrorReportRules {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

/**
 * What the error reports area feeds: the rules of an error reports package (`errorReports` of
 * `@leyyo/error` has this shape), so this package needs no dependency on it.
 */
export interface ErrorReportRulesTarget {
  /**
   * Replaces the rules of the configuration until the next change; `undefined` goes back to them.
   * The errors answered with 5xx and the developer errors are reported whatever the rules say.
   */
  setRules(
    rules: ErrorReportRules | undefined,
    change: { readonly actor: string; readonly reason?: string },
  ): void;
}

/** The rules the central application sets: a change, or the whole state at start. */
interface RulesData extends VersionedData {
  /** The rules; without them the rules of the configuration apply again. */
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly reason?: string;
}

/** A name of a rule: an FQN or a name, `prefix.*`, or `*` (as the watched errors take). */
const NAME = /^(\*|[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*(\.\*)?)$/;

/**
 * The names a change holds at most, over both lists: a sender with a bug must not grow the rules
 * (and the walk of each check) without end. A change past it is skipped whole.
 */
const MAX_NAMES = 1000;

/**
 * The error reports area of the hub: the central application chooses which errors, beside the
 * mandatory ones, a service reports to its error tracker (Sentry, an error server), by name, while
 * it runs. Off by default (`HUB_ERROR_REPORTS_CAN_SET_RULES`).
 */
export class ErrorReportsArea {
  private readonly _target: ErrorReportRulesTarget;
  /** The version of the rules applied last; -1 before any. */
  private _applied = -1;

  /** Feeds the rules of `target`. */
  constructor(target: ErrorReportRulesTarget) {
    this._target = target;
  }

  /** The area to register on the hub. */
  area(): HubArea {
    const isOn = (): boolean => config.get(HubErrorReportsConfig).canSetRules;
    const area: HubArea = {
      name: 'error-reports',
      channels: [
        {
          channel: 'error-reports.rules-changed',
          mode: 'broadcast',
          isOn,
          apply: (data) => {
            this._take(data, 'a change');
          },
        },
      ],
      resync: {
        channel: 'error-reports.rules',
        isOn: () => isOn() && config.get(HubErrorReportsConfig).shouldFetchOnStart,
        request: () => hubData.request(),
        apply: (answer) => {
          this._take(answer, 'the state at start');
        },
      },
    };
    return hubData.withKeys(area, HubErrorReportsConfig);
  }

  /** Back to no applied version. Only for tests. */
  $testReset(): void {
    this._applied = -1;
  }

  /** Applies a change or the state at start, when it has the shape of one and is for this pod. */
  private _take(data: unknown, kind: string): void {
    const rules = this._rulesOf(data);
    if (rules === undefined) {
      log.warn('error report rules of the hub with a wrong shape are skipped');
      return;
    }
    if (!hubData.isForMe(rules, this._applied, 'error-reports')) {
      return;
    }
    const isBack = rules.include === undefined && rules.exclude === undefined;
    // Written before it applies, through the audit logger no level set over the air reaches.
    hubData.audit.warn('error report rules change from the hub', {
      kind,
      version: rules.version,
      ...(isBack
        ? { back: 'config' }
        : { include: rules.include ?? [], exclude: rules.exclude ?? [] }),
      ...(rules.service === undefined ? {} : { service: rules.service }),
    });
    hubData.applying(
      {
        action: 'error-report.change',
        fields: [...(rules.include ?? []), ...(rules.exclude ?? [])],
        reason: rules.reason,
      },
      () => {
        this._target.setRules(
          isBack ? undefined : { include: rules.include ?? [], exclude: rules.exclude ?? [] },
          { actor: 'hub', ...(rules.reason === undefined ? {} : { reason: rules.reason }) },
        );
      },
    );
    this._applied = rules.version;
  }

  /** The rules, when they have the shape of them; `undefined` otherwise (they come from outside). */
  private _rulesOf(data: unknown): RulesData | undefined {
    const value = hubData.recordOf(data);
    if (
      value === undefined ||
      !hubData.isVersioned(value) ||
      !hubData.hasTexts(value, ['reason'])
    ) {
      return undefined;
    }
    const include = value['include'];
    const exclude = value['exclude'];
    const isNames = (list: unknown): boolean =>
      list === undefined ||
      (Array.isArray(list) && list.every((i) => typeof i === 'string' && NAME.test(i)));
    const count = (list: unknown): number => (Array.isArray(list) ? list.length : 0);
    if (!isNames(include) || !isNames(exclude) || count(include) + count(exclude) > MAX_NAMES) {
      return undefined;
    }
    return value as unknown as RulesData;
  }
}
