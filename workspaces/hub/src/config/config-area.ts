import { config, logger, systemInfo, type HubArea } from '@leyyo/core';
import { HubConfigConfig } from './config.ts';

/** Values by section name and key: `{ "mrp.work-orders": { "timeout": 40 } }`. */
type SectionValues = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/**
 * What the config area feeds: an applier of changes (`configChanges`, `settingsChanges` of
 * `@leyyo/app-config` have this shape), so this package needs no dependency on it.
 */
export interface ConfigChangesTarget {
  /** The sections a change may name, with their sealed, secret and open fields; declared upstream. */
  schema(): unknown;
  /** Applies a change; its outcome per section is the target's to report. */
  apply(
    values: SectionValues,
    options: { readonly actor: string; readonly reason?: string },
  ): Promise<unknown>;
}

/** The values the central application sets: a change, or the whole state at start. */
interface ValuesData {
  /** The service it is for; every service without it. */
  readonly service?: string;
  /** Raised by the central application with every change; an older one is skipped. */
  readonly version: number;
  /** Values of config sections, by path and key. */
  readonly config?: SectionValues;
  /** Values of settings, by FQN and field. */
  readonly settings?: SectionValues;
  readonly reason?: string;
}

/**
 * The config area of the hub (`docs/hooks.md` of leyyo/common-mono, section 6): it declares the
 * schemas of the service (sealed and secret fields marked, so the config server never offers
 * them), takes the values the central application changes, and their state at start. Secrets
 * never come this way: a change of the hub is no rotation.
 */
export class ConfigArea {
  private readonly _config: ConfigChangesTarget;
  private readonly _settings: ConfigChangesTarget | undefined;
  /** The version of the values applied last; -1 before any. */
  private _applied = -1;

  /** Feeds `configTarget`, and `settingsTarget` when given. */
  constructor(configTarget: ConfigChangesTarget, settingsTarget?: ConfigChangesTarget) {
    this._config = configTarget;
    this._settings = settingsTarget;
  }

  /** The area to register on the hub. */
  area(): HubArea {
    const log = logger.named('leyyo.hub.ConfigArea');
    return {
      name: 'config',
      declare: () => ({
        service: systemInfo.serviceName,
        config: this._config.schema(),
        ...(this._settings === undefined ? {} : { settings: this._settings.schema() }),
      }),
      channels: [
        {
          channel: 'config.values-changed',
          mode: 'broadcast',
          apply: async (data) => {
            const values = this._valuesOf(data);
            if (values === undefined) {
              log.warn('values of the hub with a wrong shape are skipped');
              return;
            }
            if (this._isForMe(values)) {
              await this._apply(values);
            }
          },
        },
      ],
      resync: {
        channel: 'config.values',
        isOn: () => config.get(HubConfigConfig).shouldFetchOnStart,
        request: () => ({
          ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
        }),
        apply: async (answer) => {
          const values = this._valuesOf(answer);
          if (values !== undefined && this._isForMe(values)) {
            await this._apply({ ...values, reason: values.reason ?? 'the state at start' });
          }
        },
      },
    };
  }

  /** Back to no applied version. Only for tests. */
  $testReset(): void {
    this._applied = -1;
  }

  private async _apply(values: ValuesData): Promise<void> {
    this._applied = values.version;
    const options = {
      actor: 'hub',
      ...(values.reason === undefined ? {} : { reason: values.reason }),
    };
    if (values.config !== undefined) {
      await this._config.apply(values.config, options);
    }
    if (values.settings !== undefined && this._settings !== undefined) {
      await this._settings.apply(values.settings, options);
    }
  }

  /** The data, when it has the shape of values; `undefined` otherwise (it comes from outside). */
  private _valuesOf(data: unknown): ValuesData | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    // It comes from outside: every field is checked, whatever the type says.
    const value = data as Readonly<Record<string, unknown>>;
    const isSections = (v: unknown): boolean =>
      v === undefined ||
      (typeof v === 'object' &&
        v !== null &&
        Object.values(v).every((s) => typeof s === 'object' && s !== null && !Array.isArray(s)));
    return typeof value['version'] === 'number' &&
      (value['service'] === undefined || typeof value['service'] === 'string') &&
      isSections(value['config']) &&
      isSections(value['settings'])
      ? (value as unknown as ValuesData)
      : undefined;
  }

  /** Whether the values are for this service and newer than the ones applied. */
  private _isForMe(values: ValuesData): boolean {
    return (
      (values.service === undefined || values.service === systemInfo.serviceName) &&
      values.version > this._applied
    );
  }
}
