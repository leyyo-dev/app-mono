import type { BaseError } from '@leyyo/core';
import {
  callScope,
  config,
  ConfigLoadError,
  container as globalContainer,
  logger,
  runInScope,
  type ChangeAccess,
  type ChangeSection,
  type ConfigChanges,
  type Container,
  type Logger,
} from '@leyyo/core';
import { ConfigChangeRefusedError } from './change-refused.error.ts';
import { ConfigChangeRolledBackError } from './change-rolled-back.error.ts';
import type { ChangeOutcome } from './change-outcome.ts';
import { ConfigChangeTimeoutError } from './change-timeout.error.ts';
import { ConfigChangesConfig, DEFAULT_HANDLER_TIMEOUT_MS } from './config/changes.config.ts';

/** Values of a change by section name and key: `{ "mrp.work-orders": { "timeout": 40 } }`. */
export type ChangeValues = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** Who makes a change, and why. */
export interface ChangeOptions {
  /** Who made the change, e.g. a user, `hub` or `vault`. */
  readonly actor: string;
  readonly reason?: string;
  /**
   * A rotation (of a password, a key) may change secrets; any other change drops them. Sealed
   * fields never change. Only config has secrets.
   */
  readonly isRotation?: boolean;
  /** Where `@OnConfigChange` classes come from; the container of the lifecycle by default. */
  readonly container?: Container;
  /**
   * The version of the values, when their source counts them (the config server and the hub's
   * config area share one count, app-9): values of a version not above the highest applied are
   * skipped, so values that arrive late never undo a newer change. Without it the change applies.
   */
  readonly version?: number;
}

/** The changed fields with their values; secrets masked. */
export type MaskedChanges = Readonly<
  Record<string, { readonly previous: unknown; readonly next: unknown }>
>;

/** The end of a change of one section. */
export interface ChangeResult {
  /** The name of the section in the change: a config path, a settings FQN. */
  readonly section: string;
  readonly outcome: ChangeOutcome;
  /** The fields that changed (or would have); secrets masked. */
  readonly changes: MaskedChanges;
  /** `ConfigChangeRefusedError` or `ConfigChangeRolledBackError` when it was not applied. */
  readonly error?: BaseError;
}

/** One change that reached the values, kept in `audit`. */
export interface ChangeAuditEntry {
  readonly at: Date;
  readonly actor: string;
  readonly reason: string | undefined;
  readonly section: string;
  readonly changes: MaskedChanges;
  readonly outcome: Extract<ChangeOutcome, 'applied' | 'rolled-back'>;
  readonly correlationId: string | undefined;
}

/**
 * A source of values loaded once at the bootstrap stage (a config server, Vault, a settings
 * server): values by section name and key; a config source may also give environment keys
 * (`{ "DB_PASSWORD": "..." }`). These are values at the start: every field takes them.
 */
export interface RemoteValuesSource {
  /** Shown in the report and in errors. */
  readonly name: string;
  load(): Promise<Readonly<Record<string, unknown>>>;
}

/** A field of the schema the application publishes, so a config server offers only what may change. */
export interface SchemaField {
  readonly field: string;
  readonly key: string;
  readonly isSealed: boolean;
  readonly isSecret: boolean;
  /** Whether someone listens to it, so a change reaches it. */
  readonly isOpen: boolean;
}

/** A section of the schema. */
export interface SchemaSection {
  readonly name: string;
  readonly fqn: string;
  readonly fields: readonly SchemaField[];
}

/** Applies changes of config sections (`configChanges`) or settings (`settingsChanges`) while running. */
export interface ChangeApplier {
  /**
   * Applies a change, one section at a time (a newer change of a section waits for the one
   * before). For each section: sealed and secret keys are dropped silently (secrets stay in a
   * rotation), and so are fields nobody listens to; the section is checked as a whole (types,
   * rules, `validate`), and a value that does not fit refuses its whole change; then the field
   * listeners run, then the section's, each awaited; a failing one, or one that takes longer than
   * `CONFIG_CHANGES_HANDLER_TIMEOUT_MS` (30 s by default), puts the section back and the next
   * change of the section goes on. Never throws for the data: each section's end is in the
   * results, logged and audited. Values with a `version` not above the highest applied are
   * skipped (no results, one `info` line).
   */
  apply(values: ChangeValues, options: ChangeOptions): Promise<readonly ChangeResult[]>;
  /** The highest `version` of the values applied; `undefined` before any with a version. */
  readonly version: number | undefined;
  /** The sections a change may name, with their fields: sealed, secret, open. */
  schema(container?: Container): readonly SchemaSection[];
  /** The changes that reached the values, oldest first; the newest `CHANGE_AUDIT_LIMIT` of them. */
  readonly audit: readonly ChangeAuditEntry[];
  /** Adds a remote source, loaded at the bootstrap stage (`loadRemote`). */
  useRemote(source: RemoteValuesSource): void;
  /**
   * Loads the remote sources in order, all or nothing; called by the lifecycle at bootstrap.
   * @throws {ConfigLoadError} when a source or a value fails; nothing changed.
   */
  loadRemote(): Promise<void>;
  /** Forgets the audit, the remote sources and the container. Only for tests. */
  $testReset(): void;
}

/** The most entries `audit` keeps; the oldest go first, so a long-running service never grows. */
export const CHANGE_AUDIT_LIMIT = 1000;

/** The layer a change while running writes into. */
const CHANGE_LAYER = 'change';

/** The longest delay a timer of Node waits; a longer one fires after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

const same = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

/**
 * The applier of one engine; `ConfigChangeApplierImpl` and `SettingsChangeApplierImpl` give it
 * the access of theirs.
 */
export class ChangeApplierImpl implements ChangeApplier {
  private readonly _audit: ChangeAuditEntry[] = [];
  private readonly _queues = new Map<string, Promise<unknown>>();
  private _remotes: readonly RemoteValuesSource[] = [];
  private _container: Container | undefined;
  private _version: number | undefined;
  private readonly _log: Logger;

  /**
   * @param _access What the engine gives a config package.
   * @param kind `config` or `settings`, for logs.
   */
  constructor(
    private readonly _access: () => ChangeAccess,
    kind: string,
  ) {
    // One logger for both kinds; the kind goes into the fields of every line (y:log.3.4).
    this._log = logger.named('leyyo.config.ChangeApplier').child({ kind });
  }

  get audit(): readonly ChangeAuditEntry[] {
    return this._audit;
  }

  get version(): number | undefined {
    return this._version;
  }

  apply(values: ChangeValues, options: ChangeOptions): Promise<readonly ChangeResult[]> {
    const version = options.version;
    if (version !== undefined) {
      if (this._version !== undefined && version <= this._version) {
        this._log.info('older values skipped', {
          version,
          applied: this._version,
          actor: options.actor,
        });
        return Promise.resolve([]);
      }
      this._version = version;
    }
    const access = this._access();
    const sections = access.sections();
    return Promise.all(
      Object.entries(values).map(([name, keys]) =>
        this._enqueue(name, () =>
          runInScope('ota', () => this._applySection(access, sections, name, keys, options)),
        ),
      ),
    );
  }

  schema(container?: Container): readonly SchemaSection[] {
    const access = this._access();
    return access.sections().map((s) => {
      const open = access.openFields(s.cls, container ?? this._containerOf());
      return {
        name: s.name,
        fqn: s.fqn,
        fields: s.fields.map((f) => ({ ...f, isOpen: open.has(f.field) })),
      };
    });
  }

  useRemote(source: RemoteValuesSource): void {
    this._remotes = [...this._remotes, source];
  }

  async loadRemote(): Promise<void> {
    if (this._remotes.length === 0) {
      return;
    }
    const results = await Promise.allSettled(
      this._remotes.map(async (r) => ({ name: r.name, values: await r.load() })),
    );
    const failed = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
    if (failed.length > 0) {
      throw ConfigLoadError.of(failed, 'Remote values could not be loaded');
    }
    const access = this._access();
    const undos: (() => void)[] = [];
    try {
      for (const result of results) {
        if (result.status === 'fulfilled') {
          const values = result.value.values as ChangeValues;
          undos.push(access.stage(result.value.name, values).commit());
        }
      }
    } catch (e) {
      for (const undo of undos.reverse()) {
        undo();
      }
      throw e;
    }
  }

  /**
   * Sets the container whose `@OnConfigChange` methods run and checks every listener; called by
   * the lifecycle extension.
   * @throws {DeveloperError} `leyyo.core.config.listen-*`.
   */
  attach(container: Container): void {
    this._container = container;
    this._access().check(container);
  }

  /** Forgets the container of `attach`. */
  detach(): void {
    this._container = undefined;
  }

  $testReset(): void {
    this._audit.length = 0;
    this._queues.clear();
    this._remotes = [];
    this._container = undefined;
    this._version = undefined;
  }

  private _containerOf(options?: ChangeOptions): Container {
    return options?.container ?? this._container ?? globalContainer;
  }

  /** Runs `work` after the changes of the section given before it. */
  private _enqueue<T>(name: string, work: () => Promise<T>): Promise<T> {
    const run = (this._queues.get(name) ?? Promise.resolve()).then(work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this._queues.set(name, tail);
    void tail.then(() => {
      if (this._queues.get(name) === tail) {
        this._queues.delete(name);
      }
    });
    return run;
  }

  private async _applySection(
    access: ChangeAccess,
    sections: readonly ChangeSection[],
    name: string,
    keys: Readonly<Record<string, unknown>>,
    options: ChangeOptions,
  ): Promise<ChangeResult> {
    const refuse = (reason: string, cause?: unknown): ChangeResult => {
      const error =
        cause === undefined
          ? new ConfigChangeRefusedError({ section: name, reason })
          : ConfigChangeRefusedError.from(cause, { section: name, reason });
      this._log.warn('change refused', { section: name, actor: options.actor, reason });
      return { section: name, outcome: 'refused', changes: {}, error };
    };
    const section = sections.find((s) => s.name === name);
    if (section === undefined) {
      return refuse('unknown section');
    }
    const container = this._containerOf(options);
    const open = access.openFields(section.cls, container);
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(keys)) {
      const field = section.fields.find((f) => f.key === key);
      if (field === undefined) {
        return refuse(`unknown key ${key}`);
      }
      // Sealed and secret fields, and fields nobody listens to, are dropped silently.
      const isAllowed = field.isSealed
        ? false
        : field.isSecret
          ? options.isRotation === true
          : open.has(field.field);
      if (isAllowed) {
        kept[key] = value;
      }
    }
    if (Object.keys(kept).length === 0) {
      return { section: name, outcome: 'unchanged', changes: {} };
    }
    let stage;
    try {
      stage = access.stage(CHANGE_LAYER, { [name]: kept });
    } catch (e) {
      if (!(e instanceof ConfigLoadError)) {
        throw e;
      }
      return refuse('invalid value', e);
    }
    const staged = stage.sections.find((s) => s.cls === section.cls);
    const previous = (staged?.previous ?? {}) as Record<string, unknown>;
    const next = (staged?.next ?? {}) as Record<string, unknown>;
    const changes: Record<string, { previous: unknown; next: unknown }> = {};
    for (const key of Object.keys(kept)) {
      const field = section.fields.find((f) => f.key === key)?.field ?? key;
      if (!same(previous[field], next[field])) {
        changes[field] = { previous: previous[field], next: next[field] };
      }
    }
    if (Object.keys(changes).length === 0) {
      return { section: name, outcome: 'unchanged', changes: {} };
    }
    const masked = this._mask(section, changes);
    const undo = stage.commit();
    const handlers = access
      .handlers(section.cls, container)
      .filter((h) => h.field === undefined || Object.hasOwn(changes, h.field));
    const reversed = Object.fromEntries(
      Object.entries(changes).map(([k, v]) => [k, { previous: v.next, next: v.previous }]),
    ) as ConfigChanges;
    const ran: typeof handlers = [];
    const timeoutMs = this._handlerTimeoutMs();
    try {
      for (const handler of handlers) {
        await this._run(handler, changes, name, timeoutMs);
        ran.push(handler);
      }
    } catch (e) {
      undo();
      if (e instanceof ConfigChangeTimeoutError) {
        // Given up, not stopped: it may still finish later. It is not told again, like a failing one.
        this._log.warn('change listener timed out', {
          section: name,
          actor: options.actor,
          timeoutMs,
        });
      }
      // Those that took the change take it back, each within the same time.
      for (const handler of ran.reverse()) {
        await this._run(handler, reversed, name, timeoutMs).catch(() => undefined);
      }
      this._record(section, masked, options, 'rolled-back');
      return {
        section: name,
        outcome: 'rolled-back',
        changes: masked,
        error: ConfigChangeRolledBackError.from(e, { section: name }),
      };
    }
    this._record(section, masked, options, 'applied');
    return { section: name, outcome: 'applied', changes: masked };
  }

  /** `CONFIG_CHANGES_HANDLER_TIMEOUT_MS`, the default before the config is loaded. */
  private _handlerTimeoutMs(): number {
    const ms = config.isLoaded
      ? config.get(ConfigChangesConfig).handlerTimeoutMs
      : DEFAULT_HANDLER_TIMEOUT_MS;
    return Math.min(Math.max(ms, 1), MAX_TIMER_MS);
  }

  /**
   * Runs one listener with the changes, within `timeoutMs`; a listener that never settles cannot
   * hold the queue of its section.
   * @throws {ConfigChangeTimeoutError} when it takes longer; the listener's own error otherwise.
   */
  private async _run(
    handler: { run(changes: ConfigChanges): Promise<void> },
    changes: ConfigChanges,
    section: string,
    timeoutMs: number,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ConfigChangeTimeoutError({ section, timeoutMs }));
      }, timeoutMs);
      // A listener's time limit never keeps the process alive.
      timer.unref();
    });
    try {
      await Promise.race([Promise.resolve().then(() => handler.run(changes)), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private _mask(
    section: ChangeSection,
    changes: Readonly<Record<string, { previous: unknown; next: unknown }>>,
  ): MaskedChanges {
    return Object.fromEntries(
      Object.entries(changes).map(([field, change]) => {
        const isSecret = section.fields.find((f) => f.field === field)?.isSecret === true;
        return [field, isSecret ? { previous: '***', next: '***' } : change];
      }),
    );
  }

  private _record(
    section: ChangeSection,
    changes: MaskedChanges,
    options: ChangeOptions,
    outcome: ChangeAuditEntry['outcome'],
  ): void {
    this._audit.push({
      at: new Date(),
      actor: options.actor,
      reason: options.reason,
      section: section.name,
      changes,
      outcome,
      correlationId: callScope()?.correlationId,
    });
    if (this._audit.length > CHANGE_AUDIT_LIMIT) {
      this._audit.splice(0, this._audit.length - CHANGE_AUDIT_LIMIT);
    }
    const fields = {
      section: section.name,
      actor: options.actor,
      reason: options.reason,
      changes,
    };
    if (outcome === 'applied') {
      this._log.info('changed while running', fields);
    } else {
      this._log.warn('change rolled back', fields);
    }
  }
}
