import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { BaseError, config, Logger, logger, type HookReport } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { health, shutdown as processShutdown, Shutdown } from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  config.load({ sources: [testTool.source(values)] });
}

afterEach(() => {
  vi.restoreAllMocks();
  processShutdown.$testReset();
  logger.$testReset();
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

  test('[3.1.3] the force exit is counted after the drain delay, so the stop gets all of it', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '100', INFRA_FORCE_EXIT_AFTER_MS: '150' });
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const stop = (): Promise<readonly HookReport[]> =>
      new Promise((resolve) => {
        // Ends 200 ms after the signal: after 150 ms from the signal, before 150 ms from the stop.
        setTimeout(() => {
          resolve([]);
        }, 100);
      });
    assert.equal(await new Shutdown().run('received SIGTERM', stop), 0);
    assert.equal(exit.mock.calls.length, 0);
  });

  test('[3.1.4] a drain need longer than the force exit is warned about once', () => {
    load({ INFRA_DRAIN_DELAY_MS: '5000', INFRA_FORCE_EXIT_AFTER_MS: '10000' });
    const lines = logger.$testCapture();
    const shutdown = new Shutdown();
    shutdown.need('quick', 5_000);
    shutdown.need('scheduler', 60_000);
    shutdown.check();
    shutdown.need('scheduler', 61_000);
    const warned = lines.filter(
      (l) => l.message === 'a drain takes longer than the force exit allows',
    );
    assert.equal(warned.length, 1);
    testMatch.like(warned[0]?.fields, {
      owner: 'scheduler',
      needMs: 60_000,
      forceExitAfterMs: 10_000,
      fix: testMatch.text(/INFRA_FORCE_EXIT_AFTER_MS=65000 .* above 70/),
    });
  });

  test('[3.1.5] a shutdown without a loaded config ends with 1, never rejects', async () => {
    const lines = logger.$testCapture();
    assert.equal(await new Shutdown().run('received SIGTERM', () => Promise.resolve([])), 1);
    assert.ok(lines.some((l) => l.message === 'shutdown failed'));
  });

  test('[3.1.6] the force exit ends the process even when its log line throws', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '0', INFRA_FORCE_EXIT_AFTER_MS: '20' });
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const stop = (): Promise<readonly HookReport[]> =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolve([]);
        }, 60);
      });
    const running = new Shutdown().run('received SIGTERM', stop);
    await testTool.settle(5);
    const fatal = Object.getOwnPropertyDescriptor(Logger.prototype, 'fatal');
    assert.ok(fatal !== undefined);
    Object.defineProperty(Logger.prototype, 'fatal', {
      configurable: true,
      get: () => () => {
        throw new BaseError('stderr is gone');
      },
    });
    onTestFinished(() => {
      Object.defineProperty(Logger.prototype, 'fatal', fatal);
    });
    assert.equal(await running, 0);
    testMatch.same(exit.mock.calls, [[1]]);
  });
});
