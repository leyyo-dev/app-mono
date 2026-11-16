import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import * as core from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { health, HealthService, MetricsService, Shutdown } from '@leyyo/app-infra';
import { coreHooks } from '../src/core-hooks.ts';

// The contracts of the core as far as these tests use them. They are read from the namespace, so
// the tests load with a core that has none yet (2.0.3 and earlier) and run once it has them.
interface CoreContract {
  readonly isOn: boolean;
  $testReset(): void;
}
interface HealthChecksContract extends CoreContract {
  register(check: { name: string; critical?: boolean; check: () => Promise<unknown> }): void;
  isReady(): Promise<boolean>;
}
interface MetricFactoryContract extends CoreContract {
  createCounter(spec: { name: string; help: string; labelNames: readonly string[] }): {
    inc(labels: Readonly<Record<string, string>>, value?: number): void;
  };
}
interface DrainNeedsContract extends CoreContract {
  need(owner: string, ms: number): void;
}

const contracts = core as Readonly<Record<string, unknown>>;
const healthChecks = contracts['healthChecks'] as HealthChecksContract | undefined;
const metricFactory = contracts['metricFactory'] as MetricFactoryContract | undefined;
const drainNeeds = contracts['drainNeeds'] as DrainNeedsContract | undefined;
const hasContracts =
  healthChecks !== undefined && metricFactory !== undefined && drainNeeds !== undefined;

/** The contracts; only called in the tests that run when the core has them. */
function contractsOf(): {
  healthChecks: HealthChecksContract;
  metricFactory: MetricFactoryContract;
  drainNeeds: DrainNeedsContract;
} {
  assert.ok(healthChecks !== undefined && metricFactory !== undefined && drainNeeds !== undefined);
  return { healthChecks, metricFactory, drainNeeds };
}

/** Unplugs every backend and forgets what the core kept. */
function resetCore(): void {
  healthChecks?.$testReset();
  metricFactory?.$testReset();
  drainNeeds?.$testReset();
}

afterEach(() => {
  // Back to the state after the import: the shared parts plugged in, nothing registered.
  resetCore();
  coreHooks.plug();
  health.$testReset();
  core.config.$testReset();
});

describe('[7.1] the contracts of the core', () => {
  test('[7.1.1] plugging in answers whether the installed core has the contracts', () => {
    assert.equal(coreHooks.plug(), hasContracts);
  });

  test.runIf(hasContracts)(
    '[7.1.2] the import plugs in the shared health, metrics and shutdown',
    async () => {
      const { healthChecks: checks, metricFactory: factory, drainNeeds: needs } = contractsOf();
      assert.equal(checks.isOn, true);
      assert.equal(factory.isOn, true);
      assert.equal(needs.isOn, true);
      core.config.load({ sources: [testTool.source({ INFRA_CACHE_TTL_MS: '0' })] });
      checks.register({
        name: 'core-hooks-check',
        critical: false,
        check: () => Promise.resolve(),
      });
      const report = await health.check();
      assert.equal(report.components['core-hooks-check']?.status, 'UP');
    },
  );

  test.runIf(hasContracts)(
    '[7.1.3] the parts get what was registered, created and told before',
    async () => {
      const { healthChecks: checks, metricFactory: factory, drainNeeds: needs } = contractsOf();
      resetCore();
      core.config.load({ sources: [testTool.source({ INFRA_CACHE_TTL_MS: '0' })] });
      checks.register({
        name: 'sql-main',
        check: () => Promise.reject(new core.DeveloperError('test.down')),
      });
      const counter = factory.createCounter({
        name: 'core_hooks_total',
        help: 'A test',
        labelNames: ['kind'],
      });
      needs.need('scheduler', 1_000);
      const parts = {
        health: new HealthService(),
        metrics: new MetricsService(),
        shutdown: new Shutdown(),
      };
      assert.equal(coreHooks.plug(parts), true);
      // Plugging the same parts again changes nothing.
      assert.equal(coreHooks.plug(parts), true);
      counter.inc({ kind: 'a' }, 2);
      assert.match(await parts.metrics.render(), /core_hooks_total\{kind="a"\} 2/);
      const report = await parts.health.check();
      assert.equal(report.status, 'DOWN');
      assert.equal(await checks.isReady(), false);
    },
  );

  test.runIf(hasContracts)(
    '[7.1.4] other parts while the shared ones are plugged in are refused',
    () => {
      const parts = {
        health: new HealthService(),
        metrics: new MetricsService(),
        shutdown: new Shutdown(),
      };
      assert.equal(
        testTool.codeOf(() => coreHooks.plug(parts)),
        'leyyo.core.health-checks.taken',
      );
    },
  );
});
