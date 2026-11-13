/** Values by section and key: `{ "leyyo.entity.WorkerSettings": { "batchSize": 200 } }`. */
export type SectionValues = Record<string, Record<string, unknown>>;

/**
 * Answer of `GET /services/{basic-name}/values?environment=...` of the config server (the start of
 * a pod), and the data of `config.values-changed` on the hub (a change while running): the values
 * of the service, by config section (path) and by settings (FQN), never secrets.
 */
export interface ConfigServerValues {
  /** The service it is for; every service without it (only on the hub). */
  service?: string;
  /** Raised by the server with every change of the service; an older one is skipped. */
  version: number;
  /** Values of config sections, by path and key. */
  config?: SectionValues;
  /** Values of settings, by FQN and field. */
  settings?: SectionValues;
  /** Who made the change: a user of the server, `rollback`... */
  actor?: string;
  reason?: string;
}

/** How a change of one section ended on a pod. */
export interface ConfigSectionResult {
  /** `config` for a config section, `settings` for settings. */
  kind: 'config' | 'settings';
  /** The section: a config path, a settings FQN. */
  section: string;
  /** `applied`, `unchanged`, `refused` or `rolled-back`. */
  outcome: string;
  /** The name of the error of a refused or rolled-back change. */
  error?: string;
  /** Its message, in the service's own language. */
  message?: string;
}

/**
 * What a pod tells the server after it applied values, on `config.results` of the hub: the
 * results of every section, so the server shows them per pod. A refused or rolled-back change is
 * shown, never retried or rolled back on the other pods by itself (the user, 2026-11-13).
 */
export interface ConfigResultsReport {
  service: string;
  pod: string;
  version: number;
  results: ConfigSectionResult[];
}
