import { createHash } from 'node:crypto';
import { config, DeveloperError, isolated, lifecycleExtensions, logger } from '@leyyo/core';
import type { ChangeResult } from './change-applier.ts';
import { configChanges } from './config-changes.ts';
import { DEFAULT_SECRETS_REFRESH_MS, SecretSourcesConfig } from './config/secrets.config.ts';
import { SecretFormatError } from './secret-format.error.ts';
import { SecretReadError } from './secret-read.error.ts';
import { FQN } from './leyyo/namespace.ts';

/** A secret as a store gives it. */
export interface SecretValue {
  /** The secret as text; a JSON object when its fields are asked with `name#field`. */
  readonly value: string;
  /**
   * The version the store gives it (`VersionId`, a version number), so a rotation is seen without
   * comparing values; without one a digest of the value is compared.
   */
  readonly version?: string;
}

/**
 * A secret store: AWS Secrets Manager (`@leyyo/app-config-aws`), GCP Secret Manager
 * (`@leyyo/app-config-gcp`), Azure Key Vault (`@leyyo/app-config-azure`), HashiCorp Vault or
 * OpenBao (`@leyyo/app-config-vault`), or `SecretStoreMemory` of `@leyyo/app-config/testing`.
 */
export interface SecretStore {
  /**
   * The name of the store: the actor of its rotations, its layer in `config.report()`, logs and
   * errors (`aws-secrets-manager`, `vault`); unique among the sources.
   */
  readonly name: string;
  /**
   * Reads the current version of a secret by its name in the store.
   * @throws {unknown} whatever the store throws; `secretSources` wraps it in `SecretReadError`.
   */
  read(secret: string): Promise<SecretValue>;
}

/**
 * The secrets of the secret fields, by section path and key, each the name of a secret in the
 * store; `name#field` takes a field of a secret that is a JSON object, a text, or a number or a
 * boolean as its text (`"port": 5432` gives `5432`):
 * `{ 'shop.db': { password: 'prod/shop-db#password' } }`.
 */
export type SecretRefs = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Options of `secretSources.use(...)`. */
export interface SecretSourceOptions {
  readonly store: SecretStore;
  readonly secrets: SecretRefs;
}

/**
 * Secret stores as config sources, next to the environment and the files: each fills secret fields
 * (`@Secret`, `@ConfigKey`) at the start, above the environment, and gives a rotated secret to its
 * field while running (`configChanges.apply` with `isRotation`). A value is never logged, kept by
 * the sources, put into an error or shown by `configChanges.schema()`; the logs of a
 * rotation mask it.
 */
export interface SecretSources {
  /**
   * Adds a store with the secrets it gives; its values load at the bootstrap stage with the other
   * remote sources (`configChanges.useRemote`), all or nothing.
   * @throws {DeveloperError} `leyyo.config.secrets.invalid-options` for no secrets or an empty
   * name, `leyyo.config.secrets.duplicate` for a store name or a field given twice.
   */
  use(options: SecretSourceOptions): void;
  /**
   * Reads every secret again and applies those whose version changed, as a rotation; the timer of
   * `CONFIG_SECRETS_REFRESH_MS` calls it, and so may a rotation event (a webhook, a queue). A
   * secret that cannot be read keeps its value and is logged (`warn`); a second call while one runs
   * waits for it.
   */
  refresh(): Promise<readonly ChangeResult[]>;
  /** Forgets the sources and stops the timer. Only for tests. */
  $testReset(): void;
}

/** A secret field and where its value comes from. */
interface SecretTarget {
  readonly section: string;
  readonly key: string;
  readonly secret: string;
  readonly field: string | undefined;
}

/** A store, its targets and the versions of its secrets as last read. */
interface SecretSourceEntry {
  readonly store: SecretStore;
  readonly targets: readonly SecretTarget[];
  /** The version (or digest) of each secret as last read; never the value. */
  readonly versions: Map<string, string>;
}

const log = logger.named(FQN.of('SecretSources'));

/** The longest delay a timer of Node waits; a longer one fires after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

class SecretSourcesImpl implements SecretSources {
  private _entries: SecretSourceEntry[] = [];
  private _refreshing: Promise<readonly ChangeResult[]> | undefined;
  private _timer: ReturnType<typeof setInterval> | undefined;

  use(options: SecretSourceOptions): void {
    const targets = this._targetsOf(options);
    const name = options.store.name;
    if (this._entries.some((e) => e.store.name === name)) {
      throw this._duplicate(`store ${name}`);
    }
    for (const target of targets) {
      const isTaken = this._entries.some((e) =>
        e.targets.some((t) => t.section === target.section && t.key === target.key),
      );
      if (isTaken) {
        throw this._duplicate(`field ${target.section}.${target.key}`);
      }
    }
    const entry: SecretSourceEntry = { store: options.store, targets, versions: new Map() };
    this._entries = [...this._entries, entry];
    configChanges.useRemote({ name, load: () => this._load(entry) });
  }

  refresh(): Promise<readonly ChangeResult[]> {
    this._refreshing ??= this._refresh().finally(() => {
      this._refreshing = undefined;
    });
    return this._refreshing;
  }

  /** Starts the timer of `CONFIG_SECRETS_REFRESH_MS`; called by the lifecycle extension. */
  start(): void {
    this.stop();
    if (this._entries.length === 0) {
      return;
    }
    const ms = config.isLoaded
      ? config.get(SecretSourcesConfig).refreshMs
      : DEFAULT_SECRETS_REFRESH_MS;
    if (ms <= 0) {
      return;
    }
    this._timer = setInterval(
      () => {
        void this.refresh();
      },
      Math.min(ms, MAX_TIMER_MS),
    );
    // Looking for rotations never keeps the process alive.
    this._timer.unref();
  }

  /** Stops the timer of `start`. */
  stop(): void {
    clearInterval(this._timer);
    this._timer = undefined;
  }

  $testReset(): void {
    this.stop();
    this._entries = [];
    this._refreshing = undefined;
  }

  /**
   * The targets of the options, checked.
   * @throws {DeveloperError} `leyyo.config.secrets.invalid-options`.
   */
  private _targetsOf(options: SecretSourceOptions): readonly SecretTarget[] {
    const targets: SecretTarget[] = [];
    for (const [section, keys] of Object.entries(options.secrets)) {
      for (const [key, ref] of Object.entries(keys)) {
        const at = ref.lastIndexOf('#');
        const secret = at < 0 ? ref : ref.slice(0, at);
        const field = at < 0 ? undefined : ref.slice(at + 1);
        if (secret.trim() === '' || field?.trim() === '') {
          throw this._invalid(options.store.name, `${section}.${key}`);
        }
        targets.push({ section, key, secret, field });
      }
    }
    if (options.store.name.trim() === '' || targets.length === 0) {
      throw this._invalid(options.store.name, undefined);
    }
    return targets;
  }

  /**
   * The values of a store at the start, by section path and key.
   * @throws {DeveloperError} `leyyo.config.secrets.not-secret` for a target that is no secret field.
   * @throws {SecretReadError} or {SecretFormatError} when a secret fails; nothing is applied.
   */
  private async _load(entry: SecretSourceEntry): Promise<Record<string, Record<string, string>>> {
    this._checkTargets(entry);
    const read = await this._readAll(entry, entry.targets);
    const values: Record<string, Record<string, string>> = {};
    for (const target of entry.targets) {
      const secret = read.get(target.secret);
      if (secret !== undefined) {
        (values[target.section] ??= {})[target.key] = this._pick(entry.store, target, secret.value);
      }
    }
    for (const [secret, value] of read) {
      entry.versions.set(secret, this._versionOf(value));
    }
    return values;
  }

  /**
   * Every target is a secret field that may take values by section path and key: a store never
   * fills a field that is not a secret, so a secret never lands where it would be shown.
   */
  private _checkTargets(entry: SecretSourceEntry): void {
    const sections = configChanges.schema();
    for (const target of entry.targets) {
      const field = sections
        .find((s) => s.name === target.section)
        ?.fields.find((f) => f.key === target.key);
      if (field?.isSecret !== true) {
        throw new DeveloperError(
          'leyyo.config.secrets.not-secret',
          'A secret store fills only secret fields',
          {
            store: entry.store.name,
            target: `${target.section}.${target.key}`,
            hint: 'The section path and key name a field marked @Secret() and @ConfigKey() of a @Config section with that path.',
            fix: "@Config('shop.DbConfig', { prefix: 'DB', path: 'shop.db' })\nclass DbConfig {\n  @Field('leyyo.core.PlainText') @ConfigKey() @Secret() password!: string;\n}",
          },
        );
      }
    }
  }

  /**
   * Reads each secret of the targets once.
   * @throws {SecretReadError} for the first secret that fails.
   */
  private async _readAll(
    entry: SecretSourceEntry,
    targets: readonly SecretTarget[],
  ): Promise<Map<string, SecretValue>> {
    const names = [...new Set(targets.map((t) => t.secret))];
    return new Map(
      await Promise.all(names.map(async (n) => [n, await this._read(entry.store, n)] as const)),
    );
  }

  /** @throws {SecretReadError} when the store fails or gives no text. */
  private async _read(store: SecretStore, secret: string): Promise<SecretValue> {
    const params = { store: store.name, secret };
    let value: SecretValue;
    try {
      value = await store.read(secret);
    } catch (e) {
      throw SecretReadError.from(e, params);
    }
    if (typeof value.value !== 'string') {
      throw new SecretReadError(params);
    }
    return value;
  }

  /**
   * The value of a target: the secret, or its field (a text; a number or a boolean as its text).
   * @throws {SecretFormatError} when the field cannot be taken (the secret is no JSON object, the
   * field is missing, `null`, an object or an array); the value never goes into it.
   */
  private _pick(store: SecretStore, target: SecretTarget, value: string): string {
    if (target.field === undefined) {
      return value;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      // The parse error quotes the text; it is dropped, never a cause.
      parsed = undefined;
    }
    const field =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)[target.field]
        : undefined;
    if (typeof field === 'string') {
      return field;
    }
    // A number or a boolean is taken as its text (`port: 5432` of an AWS RDS secret): the field
    // of the config converts it as it does a value of the environment. `JSON.parse` has read the
    // number as a double by now, so one beyond 2^53 is the text of the nearest double, and one
    // beyond the doubles (`1e400`, read as `Infinity`) is no value.
    if (typeof field === 'boolean' || (typeof field === 'number' && Number.isFinite(field))) {
      return String(field);
    }
    throw new SecretFormatError({
      store: store.name,
      secret: target.secret,
      field: target.field,
    });
  }

  /** The version of a secret, or a digest of its value when the store gives none. */
  private _versionOf(value: SecretValue): string {
    return value.version ?? `sha256:${createHash('sha256').update(value.value).digest('hex')}`;
  }

  private async _refresh(): Promise<readonly ChangeResult[]> {
    const results: ChangeResult[] = [];
    for (const entry of this._entries) {
      const changed = await this._changedOf(entry);
      if (changed.size === 0) {
        continue;
      }
      const values: Record<string, Record<string, string>> = {};
      const versions = new Map<string, string>();
      for (const [secret, value] of changed) {
        // Every field of a secret, or none: a half-taken JSON secret is tried again next time.
        try {
          const picked = entry.targets
            .filter((t) => t.secret === secret)
            .map((t) => [t, this._pick(entry.store, t, value.value)] as const);
          for (const [target, text] of picked) {
            (values[target.section] ??= {})[target.key] = text;
          }
          versions.set(secret, this._versionOf(value));
        } catch (e) {
          log.warn('secret refresh failed', { store: entry.store.name, secret, error: e });
        }
      }
      if (Object.keys(values).length === 0) {
        continue;
      }
      log.info('secrets rotated', { store: entry.store.name, secrets: [...versions.keys()] });
      const applied = await configChanges.apply(values, {
        actor: entry.store.name,
        reason: 'rotation',
        isRotation: true,
      });
      results.push(...applied);
      // A rotation refused or rolled back is tried again at the next refresh.
      if (applied.every((r) => r.outcome === 'applied' || r.outcome === 'unchanged')) {
        for (const [secret, version] of versions) {
          entry.versions.set(secret, version);
        }
      }
    }
    return results;
  }

  /** The secrets of a store whose version changed since they were last read. */
  private async _changedOf(entry: SecretSourceEntry): Promise<Map<string, SecretValue>> {
    const changed = new Map<string, SecretValue>();
    const names = [...new Set(entry.targets.map((t) => t.secret))];
    await Promise.all(
      names.map(async (secret) => {
        try {
          const value = await this._read(entry.store, secret);
          if (entry.versions.get(secret) !== this._versionOf(value)) {
            changed.set(secret, value);
          }
        } catch (e) {
          log.warn('secret refresh failed', { store: entry.store.name, secret, error: e });
        }
      }),
    );
    return changed;
  }

  private _invalid(store: string, target: string | undefined): DeveloperError {
    return new DeveloperError(
      'leyyo.config.secrets.invalid-options',
      'A secret source needs a store with a name and at least one secret',
      {
        store,
        target,
        hint: 'Each secret field names a secret of the store, or a field of a JSON secret after #.',
        fix: "secretSources.use({ store, secrets: { 'shop.db': { password: 'prod/shop-db#password' } } });",
      },
    );
  }

  private _duplicate(what: string): DeveloperError {
    return new DeveloperError(
      'leyyo.config.secrets.duplicate',
      'A store name or a secret field is given by one source only',
      {
        duplicate: what,
        hint: 'Two sources of one field would race at every rotation; two stores of one name share a layer.',
        fix: "Give the second store its own name (new AwsSecretStore({ client, name: 'aws-eu' })) or drop the field from one source.",
      },
    );
  }
}

const secretSourcesImpl = new SecretSourcesImpl();

/**
 * Secret stores as sources of the secret fields:
 * `secretSources.use({ store: new AwsSecretStore({ client }), secrets: { 'shop.db': { password: 'prod/db#password' } } })`.
 */
export const secretSources: SecretSources = secretSourcesImpl;

// The values load with the remote sources at bootstrap (`configChanges.useRemote`); the timer of
// rotations runs while the lifecycle is attached. An isolated worker reads no store: the main
// thread forwards its changes, rotations included.
lifecycleExtensions.add({
  name: 'leyyo.config.SecretSources',
  attach: () => {
    if (!isolated.isWorker) {
      secretSourcesImpl.start();
    }
    return () => {
      secretSourcesImpl.stop();
    };
  },
});
