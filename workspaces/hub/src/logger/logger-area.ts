import { config, logger, systemInfo, type HubArea, type LogLevel } from '@leyyo/core';
import { hubData, type VersionedData } from '../hub-data.ts';
import { HubLoggerConfig } from '../config/hub-logger.config.ts';

/** A level patch: a level sets a rule, `null` removes it. */
type LevelPatch = Readonly<Record<string, LogLevel | null>>;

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
  };
}

/** The levels the central application sets: a change, or the whole state at start. */
interface LevelsData extends VersionedData {
  readonly levels: LevelPatch;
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
    const log = logger.named('leyyo.hub.LoggerArea');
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
            this._applied = levels.version;
            this._target.ota.setLevels(levels.levels, {
              actor: 'hub',
              ...(levels.reason === undefined ? {} : { reason: levels.reason }),
            });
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
          this._applied = levels.version;
          this._target.resetLevels('ota');
          this._target.ota.setLevels(levels.levels, { actor: 'hub', reason: 'the state at start' });
        },
      },
    };
    return hubData.withKeys(area, HubLoggerConfig);
  }

  /** Back to no applied version. Only for tests. */
  $testReset(): void {
    this._applied = -1;
  }

  /**
   * Writes the change before it applies, through the audit logger, which no level set over the air
   * reaches: a `*: silent` is seen, and so is every change after it.
   */
  private _audit(levels: LevelsData, kind: string): void {
    hubData.audit.warn('log levels change from the hub', {
      kind,
      version: levels.version,
      levels: levels.levels,
      ...(levels.reason === undefined ? {} : { reason: levels.reason }),
      ...(levels.service === undefined ? {} : { service: levels.service }),
    });
  }

  /** The data, when it has the shape of levels; `undefined` otherwise (it comes from outside). */
  private _levelsOf(data: unknown): LevelsData | undefined {
    const value = hubData.recordOf(data);
    return value !== undefined &&
      hubData.isVersioned(value) &&
      hubData.recordOf(value['levels']) !== undefined &&
      hubData.hasTexts(value, ['reason'])
      ? (value as unknown as LevelsData)
      : undefined;
  }
}
