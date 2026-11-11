import { config, logger, systemInfo, type HubArea, type LogLevel } from '@leyyo/core';
import { HubLoggerConfig } from './config.ts';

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
interface LevelsData {
  /** The service it is for; every service without it. */
  readonly service?: string;
  /** Raised by the central application with every change; an older one is skipped. */
  readonly version: number;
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
    return {
      name: 'logger',
      declare: () => ({ service: systemInfo.serviceName, loggers: logger.names() }),
      channels: [
        {
          channel: 'logger.levels-changed',
          mode: 'broadcast',
          apply: (data) => {
            const levels = this._levelsOf(data);
            if (levels === undefined) {
              log.warn('levels of the hub with a wrong shape are skipped');
              return;
            }
            if (!this._isForMe(levels)) {
              return;
            }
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
        isOn: () => config.get(HubLoggerConfig).shouldFetchOnStart,
        request: () => ({
          ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
        }),
        apply: (answer) => {
          const levels = this._levelsOf(answer);
          if (levels === undefined || !this._isForMe(levels)) {
            return;
          }
          // The whole state: the hub owns the levels set over the air.
          this._applied = levels.version;
          this._target.resetLevels('ota');
          this._target.ota.setLevels(levels.levels, { actor: 'hub', reason: 'the state at start' });
        },
      },
    };
  }

  /** Back to no applied version. Only for tests. */
  $testReset(): void {
    this._applied = -1;
  }

  /** The data, when it has the shape of levels; `undefined` otherwise (it comes from outside). */
  private _levelsOf(data: unknown): LevelsData | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    // It comes from outside: every field is checked, whatever the type says.
    const value = data as Readonly<Record<string, unknown>>;
    const { version, levels, service } = value;
    return typeof version === 'number' &&
      typeof levels === 'object' &&
      levels !== null &&
      (service === undefined || typeof service === 'string')
      ? (value as unknown as LevelsData)
      : undefined;
  }

  /** Whether the levels are for this service and newer than the ones applied. */
  private _isForMe(levels: LevelsData): boolean {
    return (
      (levels.service === undefined || levels.service === systemInfo.serviceName) &&
      levels.version > this._applied
    );
  }
}
