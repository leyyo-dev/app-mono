import {
  BaseError,
  isolated,
  lifecycleExtensions,
  logger,
  packageAssets,
  settings,
  type SettingsValues,
} from '@leyyo/core';
import { ChangeApplierImpl, type ChangeApplier } from './change-applier.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('SettingsChanges'));

/** Applies changes of settings while running, and the changes of their files. */
export interface SettingsChangeApplier extends ChangeApplier {
  /**
   * Applies the fields of the settings files that changed (e.g. a Kubernetes ConfigMap update),
   * like a change by `file`; started by the lifecycle while it runs. Returns what stops it.
   */
  watch(): () => void;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);

class SettingsChangeApplierImpl extends ChangeApplierImpl implements SettingsChangeApplier {
  constructor() {
    super(() => settings.$leyyo.useChanges(), 'settings');
  }

  watch(): () => void {
    let seen = this._readFiles();
    return packageAssets.watch('settings', () => {
      let now: SettingsValues;
      try {
        now = this._readFiles();
      } catch (e) {
        log.error('settings files could not be read', BaseError.cast(e));
        return;
      }
      // Only the fields whose value in the files changed: the others keep what changed them.
      const values: Record<string, Record<string, unknown>> = {};
      for (const [fqn, fields] of Object.entries(now)) {
        for (const [field, value] of Object.entries(fields)) {
          if (JSON.stringify(seen[fqn]?.[field]) !== JSON.stringify(value)) {
            (values[fqn] ??= {})[field] = value;
          }
        }
      }
      seen = now;
      if (Object.keys(values).length > 0) {
        this.apply(values, { actor: 'file' }).catch((e: unknown) => {
          log.error('settings files could not be applied', BaseError.cast(e));
        });
      }
    });
  }

  /** The values of every settings file, merged in order, by FQN and field. */
  private _readFiles(): SettingsValues {
    let merged: unknown = {};
    for (const file of packageAssets.read('settings', 'default.json')) {
      merged = this._merge(merged, file.value);
    }
    return isObject(merged) ? (merged as SettingsValues) : {};
  }

  /** Objects are merged key by key; anything else (lists too) replaces. */
  private _merge(base: unknown, over: unknown): unknown {
    if (!isObject(base) || !isObject(over)) {
      return over;
    }
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(over)) {
      out[k] = this._merge(out[k], v);
    }
    return out;
  }
}

/** The applier of settings. */
const settingsChangesImpl = new SettingsChangeApplierImpl();

/**
 * Changes settings while running, by FQN and field:
 * `settingsChanges.apply({ 'leyyo.entity.WorkerSettings': { batchSize: 200 } }, { actor: 'ops' })`.
 * Only the fields someone listens to change (`settings.onChange`, `@OnConfigChange`).
 */
export const settingsChanges: SettingsChangeApplier = settingsChangesImpl;

// The lifecycle loads the remote sources at bootstrap, checks every listener after the bootstrap
// hooks, and watches the settings files while running.
// An isolated worker (`isolated` of `@leyyo/core`) runs one call and ends: it neither loads the
// remote sources nor watches the files, which the main thread does for the process.
lifecycleExtensions.add({
  name: 'leyyo.config.SettingsChanges',
  bootstrap: () => (isolated.isWorker ? Promise.resolve() : settingsChangesImpl.loadRemote()),
  attach: (container) => {
    settingsChangesImpl.attach(container);
    const unwatch = isolated.isWorker ? (): void => undefined : settingsChangesImpl.watch();
    return () => {
      unwatch();
      settingsChangesImpl.detach();
    };
  },
});
