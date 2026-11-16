import * as core from '@leyyo/core';
import { health, type HealthService } from './health/health.service.ts';
import { metrics, type MetricsService } from './metrics/metrics.service.ts';
import { shutdown, type Shutdown } from './shutdown.ts';

/** The parts of the package plugged into the core. */
interface InfraParts {
  readonly health: HealthService;
  readonly metrics: MetricsService;
  readonly shutdown: Shutdown;
}

/** A contract of the core that takes one backend (`healthChecks`, `metricFactory`, `drainNeeds`). */
interface CoreHook {
  use(backend: object): void;
}

/**
 * Plugs the health service, the metrics and the shutdown of the package into the contracts of
 * `@leyyo/core` (`healthChecks`, `metricFactory`, `drainNeeds`), so the packages of the outside
 * systems register their checks, create their metrics and tell their drain needs through the core
 * and never import this package. A core without the contracts (2.0.3 and
 * earlier) is left as it is.
 * @internal
 */
export interface CoreHooks {
  /**
   * Plugs `parts` (the shared `health`, `metrics` and `shutdown` by default) into the core; again
   * with the same parts it does nothing. Answers whether the core has the contracts.
   * @throws {DeveloperError} the `taken` keys of the core when other backends are plugged in.
   */
  plug(parts?: InfraParts): boolean;
}

class CoreHooksImpl implements CoreHooks {
  plug(parts: InfraParts = { health, metrics, shutdown }): boolean {
    const healthChecks = this._find('healthChecks');
    const metricFactory = this._find('metricFactory');
    const drainNeeds = this._find('drainNeeds');
    if (healthChecks === undefined || metricFactory === undefined || drainNeeds === undefined) {
      return false;
    }
    healthChecks.use(parts.health);
    metricFactory.use(parts.metrics);
    drainNeeds.use(parts.shutdown);
    return true;
  }

  /**
   * The contract of the core by its export name; read from the namespace, so an older core
   * without it loads too.
   */
  private _find(name: string): CoreHook | undefined {
    const value = (core as Readonly<Record<string, unknown>>)[name];
    if (typeof value !== 'object' || value === null) {
      return undefined;
    }
    return typeof (value as Partial<CoreHook>).use === 'function' ? (value as CoreHook) : undefined;
  }
}

/** Plugs the package into the contracts of the core; the package does it when it is imported. */
export const coreHooks: CoreHooks = new CoreHooksImpl();

// Importing the package is the whole setup: from now on the checks, metrics and drain needs of
// every package reach the infra endpoints.
coreHooks.plug();
