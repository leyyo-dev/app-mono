import { drainNeeds, healthChecks, metricFactory } from '@leyyo/core';
import { health, type HealthService } from './health/health.service.ts';
import { metrics, type MetricsService } from './metrics/metrics.service.ts';
import { shutdown, type Shutdown } from './shutdown.ts';

/** The parts of the package plugged into the core. */
interface InfraParts {
  readonly health: HealthService;
  readonly metrics: MetricsService;
  readonly shutdown: Shutdown;
}

/**
 * Plugs the health service, the metrics and the shutdown of the package into the contracts of
 * `@leyyo/core` (`healthChecks`, `metricFactory`, `drainNeeds`), so the packages of the outside
 * systems register their checks, create their metrics and tell their drain needs through the core
 * and never import this package.
 * @internal
 */
export interface CoreHooks {
  /**
   * Plugs `parts` (the shared `health`, `metrics` and `shutdown` by default) into the core; again
   * with the same parts it does nothing.
   * @throws {DeveloperError} the `taken` keys of the core when other backends are plugged in.
   */
  plug(parts?: InfraParts): void;
}

class CoreHooksImpl implements CoreHooks {
  plug(parts: InfraParts = { health, metrics, shutdown }): void {
    healthChecks.use(parts.health);
    metricFactory.use(parts.metrics);
    drainNeeds.use(parts.shutdown);
  }
}

/** Plugs the package into the contracts of the core; the package does it when it is imported. */
export const coreHooks: CoreHooks = new CoreHooksImpl();

// Importing the package is the whole setup: from now on the checks, metrics and drain needs of
// every package reach the infra endpoints.
coreHooks.plug();
