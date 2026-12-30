import { config, hub, hubSigning, logger, systemInfo, type HubArea } from '@leyyo/core';
import type {
  ConfigDeclaration,
  ConfigResultsReport,
  ConfigSchemaSection,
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
  /** The sections a change may name, with their fields; declared upstream. */
  schema(): readonly ConfigSchemaSection[];
  /** Applies a change; its outcome per section is the target's to report. */
  apply(
    values: SectionValues,
    options: { readonly actor: string; readonly reason?: string },
  ): Promise<unknown>;
  /**
   * Listens to how the values of a source outside the hub ended (the config server's answer at the
   * start), so the area tells the refused ones too.
   */
  onSourceReport?(
    listener: (report: { readonly version: number; readonly results: unknown }) => void,
  ): void;
}

/** The values the central application sets: a change, or the whole state at start. */
type ValuesData = Readonly<ConfigServerValues>;

/**
 * The config area of the hub (`docs/hooks.md` of leyyo/common-mono, section 6): it declares the
 * schemas of the service (sealed and secret fields marked, so the config server never offers
 * them), takes the values the central application changes, and their state at start, and tells
 * it the result of every section on `config.results` (`ConfigResultsReport` of `@leyyo/app-types`),
 * so the server shows them per pod; the values its answer at the start had wrong are told the same
 * way, once the hub is up. Secrets never come this way: a change of the hub is no
 * rotation.
 */
export class ConfigArea {
  private readonly _config: ConfigChangesTarget;
  private readonly _settings: ConfigChangesTarget | undefined;
  /** The version of the values applied last; -1 before any. */
  private _applied = -1;
  /** Whether the hub runs, so a report may go up at once. */
  private _isUp = false;
  /** The newest report of each kind that did not go up yet: the hub starts after the values load. */
  private readonly _waiting = new Map<ConfigSectionResult['kind'], ConfigResultsReport>();

  /** Feeds `configTarget`, and `settingsTarget` when given. */
  constructor(configTarget: ConfigChangesTarget, settingsTarget?: ConfigChangesTarget) {
    this._config = configTarget;
    this._settings = settingsTarget;
    configTarget.onSourceReport?.((r) => {
      this._keep('config', r);
    });
    settingsTarget?.onSourceReport?.((r) => {
      this._keep('settings', r);
    });
  }

  /** The area to register on the hub. */
  area(): HubArea {
    const isOn = (): boolean => config.get(HubConfigConfig).canChange;
    const area: HubArea = {
      name: 'config',
      declare: () => {
        // Asked again while the hub is down, so a report that did not go up is tried again too.
        this._isUp = true;
        this._flush();
        return this._declaration();
      },
      halt: () => {
        this._isUp = false;
      },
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
    this._isUp = false;
    this._waiting.clear();
  }

  private _declaration(): ConfigDeclaration {
    const service = systemInfo.serviceName;
    const environment = hubData.environment;
    return {
      ...(service === undefined ? {} : { service }),
      ...(environment === undefined ? {} : { environment }),
      config: this._config.schema(),
      ...(this._settings === undefined ? {} : { settings: this._settings.schema() }),
    };
  }

  /** Keeps the report of a source outside the hub, and sends it when the hub is up. */
  private _keep(
    kind: ConfigSectionResult['kind'],
    report: { readonly version: number; readonly results: unknown },
  ): void {
    this._waiting.set(kind, this._reportOf(report.version, this._resultsOf(kind, report.results)));
    if (this._isUp) {
      this._flush();
    }
  }

  /** Sends the reports that wait; one that does not go up waits for the next declaration. */
  private _flush(): void {
    for (const [kind, report] of this._waiting) {
      this._waiting.delete(kind);
      void this._send(report).then((isSent) => {
        if (!isSent && !this._waiting.has(kind)) {
          this._waiting.set(kind, report);
        }
      });
    }
  }

  private _reportOf(version: number, results: ConfigSectionResult[]): ConfigResultsReport {
    const environment = hubData.environment;
    return {
      service: systemInfo.serviceName ?? 'unknown',
      ...(environment === undefined ? {} : { environment }),
      pod: systemInfo.instance,
      version,
      results,
    };
  }

  /**
   * Sends a report. Never in the way: the values are applied whether it goes or not. Signed with
   * HUB_REPORT_KEY when it is set, as everything a service sends up: the central application
   * refuses an unsigned report then (docs/hooks.md of leyyo/common-mono, section 6.12).
   * @returns `false` when it did not go; logged.
   */
  private async _send(report: ConfigResultsReport): Promise<boolean> {
    const transport = hub.transportOf('config');
    if (transport === undefined) {
      return false;
    }
    try {
      await hubSigning.sendReport(transport, 'config.results', report);
      return true;
    } catch (e) {
      log.warn('the results of a change could not be told', e, { version: report.version });
      return false;
    }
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
    if (results.length > 0) {
      await this._send(this._reportOf(values.version, results));
    }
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
