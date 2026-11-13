import { config, hub, logger, systemInfo, type HubArea } from '@leyyo/core';
import type {
  ConfigResultsReport,
  ConfigSectionResult,
  ConfigServerValues,
} from '@leyyo/app-types';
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
type ValuesData = Readonly<ConfigServerValues>;

/**
 * The config area of the hub (`docs/hooks.md` of leyyo/common-mono, section 6): it declares the
 * schemas of the service (sealed and secret fields marked, so the config server never offers
 * them), takes the values the central application changes, and their state at start, and tells
 * it the result of every section on `config.results` (`ConfigResultsReport` of `@leyyo/app-types`),
 * so the server shows them per pod. Secrets never come this way: a change of the hub is no
 * rotation.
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
      actor: values.actor ?? 'hub',
      ...(values.reason === undefined ? {} : { reason: values.reason }),
    };
    const results: ConfigSectionResult[] = [];
    if (values.config !== undefined) {
      results.push(...this._resultsOf('config', await this._config.apply(values.config, options)));
    }
    if (values.settings !== undefined && this._settings !== undefined) {
      results.push(
        ...this._resultsOf('settings', await this._settings.apply(values.settings, options)),
      );
    }
    const transport = hub.transportOf('config');
    if (transport === undefined || results.length === 0) {
      return;
    }
    const report: ConfigResultsReport = {
      service: systemInfo.serviceName ?? 'unknown',
      pod: systemInfo.hostname,
      version: values.version,
      results,
    };
    // Never in the way: the values are applied whether the report goes or not.
    await transport.send('config.results', report).catch((e: unknown) => {
      logger
        .named('leyyo.hub.ConfigArea')
        .warn('the results of a change could not be told', { version: values.version, cause: e });
    });
  }

  /** The results an applier answered (`ChangeResult` of `@leyyo/app-config`), as the report has them. */
  private _resultsOf(kind: 'config' | 'settings', answer: unknown): ConfigSectionResult[] {
    if (!Array.isArray(answer)) {
      return [];
    }
    return answer.flatMap((r: unknown) => {
      if (typeof r !== 'object' || r === null) {
        return [];
      }
      const { section, outcome, error } = r as {
        section?: unknown;
        outcome?: unknown;
        error?: { name?: unknown; message?: unknown };
      };
      if (typeof section !== 'string' || typeof outcome !== 'string') {
        return [];
      }
      return [
        {
          kind,
          section,
          outcome,
          ...(typeof error?.name === 'string' ? { error: error.name } : {}),
          ...(typeof error?.message === 'string' ? { message: error.message } : {}),
        },
      ];
    });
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
    const isText = (v: unknown): boolean => v === undefined || typeof v === 'string';
    return typeof value['version'] === 'number' &&
      isText(value['service']) &&
      isText(value['actor']) &&
      isText(value['reason']) &&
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
