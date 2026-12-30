import { config, hub, hubSigning, logger, systemInfo, type HubArea } from '@leyyo/core';
import type {
  ConfigResultsReport,
  ConfigSectionResult,
  ConfigServerValues,
} from '@leyyo/app-types';
import { hubData } from '../hub-data.ts';
import { HubConfigConfig } from './hub-config.config.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('ConfigArea'));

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
    const isOn = (): boolean => config.get(HubConfigConfig).canChange;
    const area: HubArea = {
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
          isOn,
          apply: async (data) => {
            const values = this._valuesOf(data);
            if (values === undefined) {
              log.warn('values of the hub with a wrong shape are skipped');
              return;
            }
            if (hubData.isForMe(values, this._applied, 'config')) {
              await this._apply(values);
            }
          },
        },
      ],
      resync: {
        channel: 'config.values',
        isOn: () => isOn() && config.get(HubConfigConfig).shouldFetchOnStart,
        request: () => hubData.request(),
        apply: async (answer) => {
          const values = this._valuesOf(answer);
          if (values !== undefined && hubData.isForMe(values, this._applied, 'config')) {
            await this._apply({ ...values, reason: values.reason ?? 'the state at start' });
          }
        },
      },
    };
    return hubData.withKeys(area, HubConfigConfig);
  }

  /** Back to no applied version. Only for tests. */
  $testReset(): void {
    this._applied = -1;
  }

  private async _apply(values: ValuesData): Promise<void> {
    const fields = Object.entries({ ...values.config, ...values.settings }).flatMap(
      ([name, keys]) => Object.keys(keys).map((key) => `${name}.${key}`),
    );
    await hubData.applying(
      { action: 'config.change', fields, user: values.actor, reason: values.reason },
      () => this._write(values),
    );
  }

  private async _write(values: ValuesData): Promise<void> {
    // Written before it applies; the section names and keys only, never the values.
    const keysOf = (sections: ValuesData['config']): Record<string, string[]> =>
      Object.fromEntries(
        Object.entries(sections ?? {}).map(([name, keys]) => [name, Object.keys(keys)]),
      );
    hubData.audit.warn('config change from the hub', {
      version: values.version,
      actor: values.actor ?? 'hub',
      ...(values.reason === undefined ? {} : { reason: values.reason }),
      config: keysOf(values.config),
      ...(values.settings === undefined ? {} : { settings: keysOf(values.settings) }),
    });
    // Marked first, so the same version delivered again while it applies is skipped; put back
    // when the apply throws, so the version comes again on the next resync (app-9).
    const previous = this._applied;
    this._applied = values.version;
    const options = {
      actor: values.actor ?? 'hub',
      ...(values.reason === undefined ? {} : { reason: values.reason }),
      version: values.version,
    };
    const results: ConfigSectionResult[] = [];
    try {
      if (values.config !== undefined) {
        results.push(
          ...this._resultsOf('config', await this._config.apply(values.config, options)),
        );
      }
      if (values.settings !== undefined && this._settings !== undefined) {
        results.push(
          ...this._resultsOf('settings', await this._settings.apply(values.settings, options)),
        );
      }
    } catch (e) {
      if (this._applied === values.version) {
        this._applied = previous;
      }
      throw e;
    }
    const transport = hub.transportOf('config');
    if (transport === undefined || results.length === 0) {
      return;
    }
    const report: ConfigResultsReport = {
      service: systemInfo.serviceName ?? 'unknown',
      pod: systemInfo.instance,
      version: values.version,
      results,
    };
    // Never in the way: the values are applied whether the report goes or not. Signed with
    // HUB_REPORT_KEY when it is set, as everything a service sends up: the central application
    // refuses an unsigned report then (docs/hooks.md of leyyo/common-mono, section 6.12).
    await Promise.resolve()
      .then(() => hubSigning.sendReport(transport, 'config.results', report))
      .catch((e: unknown) => {
        log.warn('the results of a change could not be told', e, { version: values.version });
      });
  }

  /** The results an applier answered (`ChangeResult` of `@leyyo/app-config`), as the report has them. */
  private _resultsOf(kind: 'config' | 'settings', answer: unknown): ConfigSectionResult[] {
    if (!Array.isArray(answer)) {
      return [];
    }
    return answer.flatMap((r: unknown) => {
      if (hubData.recordOf(r) === undefined) {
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
    const value = hubData.recordOf(data);
    const isSections = (v: unknown): boolean => {
      const sections = v === undefined ? {} : hubData.recordOf(v);
      return (
        sections !== undefined &&
        Object.values(sections).every((s) => hubData.recordOf(s) !== undefined)
      );
    };
    return value !== undefined &&
      hubData.isVersioned(value) &&
      hubData.hasTexts(value, ['actor', 'reason']) &&
      isSections(value['config']) &&
      isSections(value['settings'])
      ? (value as unknown as ValuesData)
      : undefined;
  }
}
