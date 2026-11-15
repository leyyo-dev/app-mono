import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { BaseError, config, type HookReport } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { health, Shutdown } from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  config.load({ sources: [testTool.source(values)] });
}

afterEach(() => {
  config.$testReset();
});

describe('[3.1] graceful shutdown', () => {
  test('[3.1.1] the readiness fails first, the application stops after the drain delay, once', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '20', INFRA_CACHE_TTL_MS: '0' });
    const shutdown = new Shutdown();
    const steps: string[] = [];
    const stop = async (): Promise<readonly HookReport[]> => {
      steps.push(`stop ${(await health.check()).status}`);
      return [];
    };
    const started = Date.now();
    const first = shutdown.run('received SIGTERM', stop);
    const second = shutdown.run('received SIGINT', stop);
    assert.equal(shutdown.isRunning, true);
    assert.equal((await health.check()).reason, 'received SIGTERM');
    assert.equal(await first, 0);
    assert.equal(await second, 0);
    assert.ok(Date.now() - started >= 15);
    testMatch.same(steps, ['stop DOWN']);
  });

  test('[3.1.2] a failed hook or a failed stop ends with 1', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '0' });
    const failed: HookReport = {
      stage: 'shutdown',
      target: 'Db',
      member: 'close',
      durationMs: 1,
      error: new BaseError('closing failed'),
    };
    assert.equal(await new Shutdown().run('test', () => Promise.resolve([failed])), 1);
    assert.equal(
      await new Shutdown().run('test', () => Promise.reject(new BaseError('stop failed'))),
      1,
    );
  });
});
