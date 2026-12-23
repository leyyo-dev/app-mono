import { afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError, drainNeeds, healthChecks, metricFactory } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { health, metrics, shutdown } from '@leyyo/app-infra';
import type { CoreHooks } from '../src/core-hooks.ts';

// `core-hooks.ts` is internal: its tests run on the sources only. Under `dist` a static import
// would load a second copy of the package beside the built one.
const IS_DIST = process.env['LEYYO_TEST_MODE'] === 'dist';
let coreHooks: CoreHooks;

beforeAll(async () => {
  if (!IS_DIST) {
    ({ coreHooks } = await import('../src/core-hooks.ts'));
  }
});

/** Unplugs every backend and forgets what the core kept. */
function resetCore(): void {
  healthChecks.$testReset();
  metricFactory.$testReset();
  drainNeeds.$testReset();
}

afterEach(() => {
  // Back to the state after the import: the shared parts plugged in, nothing registered.
  if (!IS_DIST) {
    resetCore();
    coreHooks.plug();
  }
  health.$testReset();
  config.$testReset();
});

describe('the contracts of the core', () => {
  test.skipIf(IS_DIST)('[app-t100] plugging in the shared parts again does nothing', () => {
    assert.doesNotThrow(() => {
      coreHooks.plug();
    });
    assert.equal(healthChecks.isOn, true);
  });

  test('[app-t101] the import plugs in the shared health, metrics and shutdown', async () => {
    assert.equal(healthChecks.isOn, true);
    assert.equal(metricFactory.isOn, true);
    assert.equal(drainNeeds.isOn, true);
    config.load({ sources: [testTool.source({ INFRA_CACHE_TTL_MS: '0' })] });
    healthChecks.register({
      name: 'core-hooks-check',
      critical: false,
      check: () => Promise.resolve(),
    });
    const report = await health.check();
    assert.equal(report.components['core-hooks-check']?.status, 'UP');
  });

  test.skipIf(IS_DIST)(
    '[app-t102] the parts get what was registered, created and told before',
    async () => {
      resetCore();
      config.load({ sources: [testTool.source({ INFRA_CACHE_TTL_MS: '0' })] });
      healthChecks.register({
        name: 'sql-main',
        check: () => Promise.reject(new DeveloperError('test.down')),
      });
      const counter = metricFactory.createCounter({
        name: 'core_hooks_total',
        help: 'A test',
        labelNames: ['kind'],
      });
      drainNeeds.need('scheduler', 1_000);
      const parts = { health, metrics, shutdown };
      coreHooks.plug(parts);
      // Plugging the same parts again changes nothing.
      assert.doesNotThrow(() => {
        coreHooks.plug(parts);
      });
      counter.inc({ kind: 'a' }, 2);
      assert.match(await parts.metrics.render(), /core_hooks_total\{kind="a"\} 2/);
      const report = await parts.health.check();
      assert.equal(report.status, 'DOWN');
      assert.equal(await healthChecks.isReady(), false);
    },
  );

  test.skipIf(IS_DIST)(
    '[app-t103] other parts while the shared ones are plugged in are refused',
    () => {
      // Parts other than the shared ones: objects of their own over the shared instances.
      const parts = {
        health: Object.create(health) as typeof health,
        metrics: Object.create(metrics) as typeof metrics,
        shutdown: Object.create(shutdown) as typeof shutdown,
      };
      assert.equal(
        testTool.codeOf(() => {
          coreHooks.plug(parts);
        }),
        'leyyo.core.health-checks.taken',
      );
    },
  );
});
