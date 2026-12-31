import { createHash } from 'node:crypto';
import {
  config,
  DeveloperError,
  isolated,
  lifecycleExtensions,
  logger,
  type ConfigKeyOwner,
} from '@leyyo/core';
import type { ChangeResult, KeyChange } from './change-applier.ts';
import { configChangeApplier, configChanges } from './config-changes.ts';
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
 * The fields a store fills, each with the name of a secret in the store. Two forms, also mixed:
 *
 * - by environment key, for any `@Config` section, those of leyyo's own drivers and the hub
 *   included: `{ SQL_POSTGRES_USER: 'prod/db#user', SQL_POSTGRES_PASSWORD: 'prod/db#password' }`,
 *   `SQL_POSTGRES_REPORTS_PASSWORD` for the connection named `reports`. A field that is not a
 *   secret (the user) is filled only beside a secret one of its section, from the same secret, so
 *   the two always belong together. A required field needs no value in the environment: its
 *   section waits for the store, and the start fails when the store gives none;
 * - by section path and `@ConfigKey`, for the secret fields of an own section with a path:
 *   `{ 'shop.db': { password: 'prod/shop-db#password' } }`.
 *
 * `name#field` takes a field of a secret that is a JSON object, a text, or a number or a
 * boolean as its text (`"port": 5432` gives `5432`).
 */
export type SecretRefs = Readonly<Record<string, string | Readonly<Record<string, string>>>>;

/** Options of `secretSources.use(...)`. */
export interface SecretSourceOptions {
  readonly store: SecretStore;
  readonly secrets: SecretRefs;
}

/**
 * Secret stores as config sources, next to the environment and the files: each fills secret fields
 * at the start, above the environment and before the first driver opens, and gives a rotated
 * secret to its fields while running. A field bound by its environment key that is `@Sealed` (the
 * user and the password of a database connection) keeps the value of the start: its rotation is
 * logged (`warn`) and taken by the next start, never by a part of the fields. A value is never logged, kept by
 * the sources, put into an error or shown by `configChanges.schema()`; the logs of a
 * rotation mask it.
 */
export interface SecretSources {
  /**
   * Adds a store with the secrets it gives; its values load at the bootstrap stage with the other
   * remote sources (`configChanges.useRemote`), all or nothing.
   * @throws {DeveloperError} `leyyo.config.secrets.invalid-options` for no secrets or an empty
   * name, `leyyo.config.secrets.duplicate` for a store name or a field given twice. At the
   * start: `leyyo.config.secrets.unknown-key` for an environment key of no field,
   * `leyyo.config.secrets.not-secret` for a field a store may not fill.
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
  /** The path of the section; `undefined` for a target named by its environment key. */
  readonly section: string | undefined;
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

/** The name of a target as the options give it, for errors and to find one given twice. */
const nameOf = (target: Pick<SecretTarget, 'section' | 'key'>): string =>
  target.section === undefined ? target.key : `${target.section}.${target.key}`;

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
        e.targets.some((t) => nameOf(t) === nameOf(target)),
      );
      if (isTaken) {
        throw this._duplicate(`field ${nameOf(target)}`);
      }
    }
    const entry: SecretSourceEntry = { store: options.store, targets, versions: new Map() };
    this._entries = [...this._entries, entry];
    config.$leyyo.expectLate(targets.filter((t) => t.section === undefined).map((t) => t.key));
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
    const refs = Object.entries(options.secrets).flatMap<{
      readonly section: string | undefined;
      readonly key: string;
      readonly ref: string;
    }>(([name, value]) =>
      typeof value === 'string'
        ? [{ section: undefined, key: name, ref: value }]
        : Object.entries(value).map(([key, ref]) => ({ section: name, key, ref })),
    );
    const targets = refs.map(({ section, key, ref }): SecretTarget => {
      const at = ref.lastIndexOf('#');
      const secret = at < 0 ? ref : ref.slice(0, at);
      const field = at < 0 ? undefined : ref.slice(at + 1);
      if (secret.trim() === '' || field?.trim() === '') {
        throw this._invalid(options.store.name, nameOf({ section, key }));
      }
      return { section, key, secret, field };
    });
    if (options.store.name.trim() === '' || targets.length === 0) {
      throw this._invalid(options.store.name, undefined);
    }
    return targets;
  }

  /**
   * The values of a store at the start, by section path and key or by environment key.
   * @throws {DeveloperError} `leyyo.config.secrets.not-secret`, `leyyo.config.secrets.unknown-key`
   * for a target the store may not fill.
   * @throws {SecretReadError} or {SecretFormatError} when a secret fails; nothing is applied.
   */
  private async _load(entry: SecretSourceEntry): Promise<Record<string, unknown>> {
    this._checkTargets(entry);
    const read = await this._readAll(entry, entry.targets);
    const values: Record<string, unknown> = {};
    const sections: Record<string, Record<string, string>> = {};
    for (const target of entry.targets) {
      const secret = read.get(target.secret);
      if (secret === undefined) {
        continue;
      }
      const text = this._pick(entry.store, target, secret.value);
      if (target.section === undefined) {
        values[target.key] = text;
      } else {
        (sections[target.section] ??= {})[target.key] = text;
      }
    }
    Object.assign(values, sections);
    for (const [secret, value] of read) {
      entry.versions.set(secret, this._versionOf(value));
    }
    return values;
  }

  /**
   * Every target is a secret field, or by its environment key a field beside a secret one of its
   * section that the same secret fills (a user beside its password): a store never fills any
   * other field, so a secret never lands where it would be shown.
   */
  private _checkTargets(entry: SecretSourceEntry): void {
    const sections = configChanges.schema();
    const byPath = new Set(this._entries.flatMap((e) => e.targets).map(nameOf));
    for (const target of entry.targets) {
      if (target.section === undefined) {
        const owner = this._ownerOf(entry, target);
        if (owner.configKey !== undefined && byPath.has(`${owner.section}.${owner.configKey}`)) {
          throw this._duplicate(`field ${target.key} (${owner.section}.${owner.configKey})`);
        }
        if (!owner.isSecret && !this._isBesideSecret(entry, target, owner)) {
          throw new DeveloperError(
            'leyyo.config.secrets.not-secret',
            'A secret store fills only secret fields and what belongs to them',
            {
              store: entry.store.name,
              target: target.key,
              hint: 'A field that is not marked @Secret() is filled only together with a secret field of its section, from the same secret: a user beside its password.',
              fix: "secretSources.use({ store, secrets: { SQL_POSTGRES_USER: 'prod/db#user', SQL_POSTGRES_PASSWORD: 'prod/db#password' } });",
            },
          );
        }
        continue;
      }
      const field = sections
        .find((s) => s.name === target.section)
        ?.fields.find((f) => f.key === target.key);
      if (field?.isSecret !== true) {
        throw new DeveloperError(
          'leyyo.config.secrets.not-secret',
          'A secret store fills only secret fields',
          {
            store: entry.store.name,
            target: nameOf(target),
            hint: 'The section path and key name a field marked @Secret() and @ConfigKey() of a @Config section with that path.',
            fix: "@Config('shop.DbConfig', { prefix: 'DB', path: 'shop.db' })\nclass DbConfig {\n  @Field('leyyo.core.PlainText') @ConfigKey() @Secret() password!: string;\n}",
          },
        );
      }
    }
  }

  /**
   * The field of a target named by its environment key.
   * @throws {DeveloperError} `leyyo.config.secrets.unknown-key` when no field has the key.
   */
  private _ownerOf(entry: SecretSourceEntry, target: SecretTarget): ConfigKeyOwner {
    const owner = config.$leyyo.keyOwner(target.key);
    if (owner === undefined) {
      throw new DeveloperError(
        'leyyo.config.secrets.unknown-key',
        `${target.key} is the environment key of no config field`,
        {
          store: entry.store.name,
          target: target.key,
          hint: 'A secret is bound to the environment key of a field of a @Config class that is loaded; the key of a named connection exists once its driver is configured, and an @Alias is no key of its own.',
          fix: `Correct ${target.key}, import the package whose config has it, or remove it from secretSources.use(...).`,
        },
      );
    }
    return owner;
  }

  /** Whether the secret of a target also fills a secret field of the same section. */
  private _isBesideSecret(
    entry: SecretSourceEntry,
    target: SecretTarget,
    owner: ConfigKeyOwner,
  ): boolean {
    return entry.targets.some((t) => {
      if (t.section !== undefined || t === target || t.secret !== target.secret) {
        return false;
      }
      const other = config.$leyyo.keyOwner(t.key);
      return other?.isSecret === true && other.cls === owner.cls;
    });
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
    // `secretName`, not `secret`: the logs mask every param whose name ends with `secret`.
    const params = { store: store.name, secretName: secret };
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
      secretName: target.secret,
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
      const keys: KeyChange[] = [];
      const versions = new Map<string, string>();
      for (const [secret, value] of changed) {
        // Every field of a secret, or none: a half-taken JSON secret is tried again next time.
        try {
          const picked = entry.targets
            .filter((t) => t.secret === secret)
            .map((t) => [t, this._pick(entry.store, t, value.value)] as const);
          for (const [target, text] of picked) {
            if (target.section === undefined) {
              keys.push({ key: target.key, value: text, owner: this._ownerOf(entry, target) });
            } else {
              (values[target.section] ??= {})[target.key] = text;
            }
          }
          versions.set(secret, this._versionOf(value));
        } catch (e) {
          log.warn('secret refresh failed', {
            store: entry.store.name,
            secretName: secret,
            error: e,
          });
        }
      }
      if (versions.size === 0) {
        continue;
      }
      log.info('secrets rotated', { store: entry.store.name, secrets: [...versions.keys()] });
      const options = { actor: entry.store.name, reason: 'rotation', isRotation: true };
      const applied = [
        ...(await configChanges.apply(values, options)),
        ...(await configChangeApplier.applyKeys(this._openKeys(entry, keys), options)),
      ];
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

  /**
   * The keys a rotation may change while running. A section with a `@Sealed` field among them (the
   * user and the password of a connection) keeps all of them until the next start, so a new
   * password is never used with the old user.
   */
  private _openKeys(entry: SecretSourceEntry, keys: readonly KeyChange[]): readonly KeyChange[] {
    const sealed = new Set(keys.filter((k) => k.owner.isSealed).map((k) => k.owner.cls));
    const waiting = keys.filter((k) => sealed.has(k.owner.cls));
    if (waiting.length > 0) {
      log.warn('a rotated secret is taken at the next start; its fields are sealed', {
        store: entry.store.name,
        keys: waiting.map((k) => k.key),
      });
    }
    return keys.filter((k) => !sealed.has(k.owner.cls));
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
          log.warn('secret refresh failed', {
            store: entry.store.name,
            secretName: secret,
            error: e,
          });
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
        fix: "secretSources.use({ store, secrets: { SQL_POSTGRES_PASSWORD: 'prod/db#password' } });",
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
 * `secretSources.use({ store: new AwsSecretStore({ client }), secrets: { SQL_POSTGRES_USER: 'prod/db#user', SQL_POSTGRES_PASSWORD: 'prod/db#password' } })`.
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
