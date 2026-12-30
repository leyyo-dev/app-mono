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
  /**
   * The code of the environment it is for (`HUB_SERVICE_ENVIRONMENT` of the pods); every environment
   * without it. A pod skips the values of another environment, and those that name one while it has
   * no code of its own.
   */
  environment?: string;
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
  /** The code of the environment of the pod, when it has one. */
  environment?: string;
  pod: string;
  version: number;
  results: ConfigSectionResult[];
}

/** A field of a declared section, so a config server offers only what may change. */
export interface ConfigSchemaField {
  readonly field: string;
  readonly key: string;
  readonly isSealed: boolean;
  readonly isSecret: boolean;
  /** Whether someone listens to it, so a change reaches it. */
  readonly isOpen: boolean;
  /** Its type expression without the options of a format: `leyyo.core.Integer | undefined`. */
  readonly type?: string;
  /**
   * What its type and its rules say of a value, as keywords of JSON Schema: `{ type: 'integer',
   * minimum: 1, maximum: 9 }`, `{ enum: ['x', 'y'] }`; `items` for the items of a list. For a first
   * check before a change is sent: a rule in code (`validate`) is not in it, so the pod has the last
   * word.
   * @see JSON Schema 2020-12
   */
  readonly limits?: Readonly<Record<string, unknown>>;
  /**
   * The default in code: a text, a number, a boolean, `null`, or a list of them. Left out for a
   * secret, for any other value, and for a text that holds a user and a password (a URL).
   */
  readonly default?: unknown;
}

/** A declared section: a config section by its path, settings by their FQN. */
export interface ConfigSchemaSection {
  readonly name: string;
  readonly fqn: string;
  readonly fields: readonly ConfigSchemaField[];
}

/** The data of `config.declared` on the hub: the sections of a service a change may name. */
export interface ConfigDeclaration {
  readonly service?: string;
  /** The code of the environment of the pod, when it has one. */
  readonly environment?: string;
  readonly config: readonly ConfigSchemaSection[];
  readonly settings?: readonly ConfigSchemaSection[];
}
