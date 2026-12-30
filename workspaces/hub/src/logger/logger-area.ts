import { config, logger, systemInfo, type HubArea, type LogLevel } from '@leyyo/core';
import { hubData, type VersionedData } from '../hub-data.ts';
import { HubLoggerConfig } from '../config/hub-logger.config.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('LoggerArea'));

/**
 * A level patch: a level sets a rule, `{ level, expiresAt }` one that the pod ends itself at that
 * moment (milliseconds since the epoch), `null` removes it.
 */
type LevelPatch = Readonly<
  Record<string, LogLevel | { readonly level: LogLevel; readonly expiresAt: number } | null>
>;

/**
 * A level for the calls whose context matches (`CallLevelRule` of `@leyyo/log-levels`): the
 * fields and their values, the loggers (all when left out), the level, how long it holds and the
 * part of the calls it holds for.
 */
export interface CallLevelData {
  readonly when: Readonly<Record<string, string | readonly string[]>>;
  readonly logger?: string;
  readonly level: LogLevel;
  readonly ttlMs: number;
  readonly sample?: number;
}

/**
 * What the logger area feeds: the OTA layer of a levels package (`logLevels` of
 * `@leyyo/log-levels` has this shape), so this package needs no dependency on it.
 */
export interface LoggerLevelsTarget {
  /** Removes every rule of the OTA layer. */
  resetLevels(layer: 'ota'): unknown;
  readonly ota: {
    /** Applies level rules key by key, with who changes them. */
    setLevels(
      patch: LevelPatch,
      change: { readonly actor: string; readonly reason?: string },
    ): readonly string[];
    /**
     * Replaces the call rules of the OTA layer, with who changes them (`@leyyo/log-levels` 2.0.14
     * and later); without it the call rules of the hub are skipped with a warning.
     */
    setCallLevels?(
      rules: readonly CallLevelData[],
      change: { readonly actor: string; readonly reason?: string },
    ): readonly unknown[];
  };
}

/**
 * The levels the central application sets: a change, or the whole state at start. `levels` are
 * the name rules, `callLevels` the call rules of OTA (log-69); a change without `callLevels` keeps
 * the call rules, one with them replaces them.
 */
interface LevelsData extends VersionedData {
  readonly levels?: LevelPatch;
  readonly callLevels?: readonly CallLevelData[];
  readonly reason?: string;
}

/**
 * The logger area of the hub (`docs/hooks.md` of leyyo/common-mono, section 6): it declares the
 * names of the loggers, takes the levels the central application sets for them, and their state
 * at start.
 */
export class LoggerArea {
  private readonly _target: LoggerLevelsTarget;
  /** The version of the levels applied last; -1 before any. */
  private _applied = -1;

  /** Feeds the OTA layer of `target`. */
  constructor(target: LoggerLevelsTarget) {
    this._target = target;
  }

  /** The area to register on the hub. */
  area(): HubArea {
    const isOn = (): boolean => config.get(HubLoggerConfig).canSetLevels;
    const area: HubArea = {
      name: 'logger',
      declare: () => ({ service: systemInfo.serviceName, loggers: logger.names() }),
      channels: [
        {
          channel: 'logger.levels-changed',
          mode: 'broadcast',
          isOn,
          apply: (data) => {
            const levels = this._levelsOf(data);
            if (levels === undefined) {
              log.warn('levels of the hub with a wrong shape are skipped');
              return;
            }
            if (!hubData.isForMe(levels, this._applied, 'logger')) {
              return;
            }
            this._audit(levels, 'a change');
            this._apply(levels, {
              actor: 'hub',
              ...(levels.reason === undefined ? {} : { reason: levels.reason }),
            });
            // Marked once applied: a version whose rules were refused comes again (app-9).
            this._applied = levels.version;
          },
        },
      ],
      resync: {
        channel: 'logger.levels',
        isOn: () => isOn() && config.get(HubLoggerConfig).shouldFetchOnStart,
        request: () => hubData.request(),
        apply: (answer) => {
          const levels = this._levelsOf(answer);
          if (levels === undefined || !hubData.isForMe(levels, this._applied, 'logger')) {
            return;
          }
          // The whole state: the hub owns the levels set over the air.
          this._audit(levels, 'the state at start');
          this._target.resetLevels('ota');
          this._apply(levels, { actor: 'hub', reason: 'the state at start' });
          this._applied = levels.version;
        },
      },
    };
    return hubData.withKeys(area, HubLoggerConfig);
  }

  /** Back to no applied version. Only for tests. */
  $testReset(): void {
    this._applied = -1;
  }

  /** Feeds the name rules and the call rules of the data into the OTA layer. */
  private _apply(levels: LevelsData, change: { actor: string; reason?: string }): void {
    hubData.applying(
      {
        action: 'log-level.change',
        fields: Object.keys(levels.levels ?? {}),
        reason: change.reason,
      },
      () => {
        this._setLevels(levels, change);
      },
    );
  }

  private _setLevels(levels: LevelsData, change: { actor: string; reason?: string }): void {
    if (levels.levels !== undefined) {
      this._target.ota.setLevels(levels.levels, change);
    }
    if (levels.callLevels === undefined) {
      return;
    }
    if (this._target.ota.setCallLevels === undefined) {
      log.warn('call levels of the hub are skipped: the levels package takes none');
      return;
    }
    this._target.ota.setCallLevels(levels.callLevels, change);
  }

  /**
   * Writes the change before it applies, through the audit logger, which no level set over the air
   * reaches: a `*: silent` is seen, and so is every change after it.
   */
  private _audit(levels: LevelsData, kind: string): void {
    hubData.audit.warn('log levels change from the hub', {
      kind,
      version: levels.version,
      ...(levels.levels === undefined ? {} : { levels: levels.levels }),
      // The levels package writes the call rules itself, the values of a `pii` field hashed.
      ...(levels.callLevels === undefined ? {} : { callLevels: levels.callLevels.length }),
      ...(levels.reason === undefined ? {} : { reason: levels.reason }),
      ...(levels.service === undefined ? {} : { service: levels.service }),
    });
  }

  /**
   * The data, when it has the shape of levels: a version and `levels`, `callLevels` or both;
   * `undefined` otherwise (it comes from outside). The rules in `callLevels` are checked one by one
   * by the levels package.
   */
  private _levelsOf(data: unknown): LevelsData | undefined {
    const value = hubData.recordOf(data);
    if (
      value === undefined ||
      !hubData.isVersioned(value) ||
      !hubData.hasTexts(value, ['reason'])
    ) {
      return undefined;
    }
    const levels = value['levels'];
    const calls = value['callLevels'];
    const hasLevels = levels !== undefined && hubData.recordOf(levels) !== undefined;
    const hasCalls = Array.isArray(calls);
    return (hasLevels || hasCalls) &&
      (levels === undefined || hasLevels) &&
      (calls === undefined || hasCalls)
      ? (value as unknown as LevelsData)
      : undefined;
  }
}
