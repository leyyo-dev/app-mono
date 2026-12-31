import { config, isolated, lifecycleExtensions } from '@leyyo/core';
import { ChangeApplierImpl, type ChangeApplier } from './change-applier.ts';

/** The applier of config sections. A rotation (`isRotation`) may change secrets. */
const configChangesImpl = new ChangeApplierImpl(() => config.$leyyo.useChanges(), 'config');

/**
 * Changes config sections while running, by section path and `@ConfigKey`:
 * `configChanges.apply({ 'mrp.work-orders': { timeout: 40 } }, { actor: 'ops' })`. Only the
 * fields someone listens to change (`config.onChange`, `@OnConfigChange`).
 */
export const configChanges: ChangeApplier = configChangesImpl;

/** The applier with what only this package uses (not exported from it). */
export const configChangeApplier: ChangeApplierImpl = configChangesImpl;

/** The start: the remote sources, then the sections that waited for them (`secretSources`). */
async function bootstrap(): Promise<void> {
  if (!isolated.isWorker) {
    await configChangesImpl.loadRemote();
  }
  config.$leyyo.endLate();
}

// The lifecycle loads the remote sources at bootstrap and checks every listener after the
// bootstrap hooks. An isolated worker loads none: it takes the main thread's config, remote layers
// included, and the main thread forwards its changes (`isolated` of `@leyyo/core`).
lifecycleExtensions.add({
  name: 'leyyo.config.ConfigChanges',
  // Before the other extensions, which may read the config.
  isFirst: true,
  bootstrap,
  attach: (container) => {
    configChangesImpl.attach(container);
    return () => {
      configChangesImpl.detach();
    };
  },
});
