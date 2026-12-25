import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  BaseError,
  config,
  ConfigLoadError,
  Container,
  Injectable,
  Lifecycle,
  Logger,
  logger,
  OnDrain,
  OnShutdown,
  Registry,
  type HookReport,
  type StopOptions,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { health, InfraConfig, shutdown } from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  config.load({ sources: [testTool.source(values)] });
}

afterEach(() => {
  vi.restoreAllMocks();
  shutdown.$testReset();
  logger.$testReset();
  config.$testReset();
});

describe('graceful shutdown', () => {
  test('[app-t128] the readiness fails first, the application stops after the drain delay, once', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '20', INFRA_CACHE_TTL_MS: '0' });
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

  test('[app-t288] without INFRA_DRAIN_DELAY_MS a developer machine stops at once and a pod waits 5 s', () => {
    // Read from the line of the start; the wait itself is not sat out.
    const delayOf = (values: Record<string, unknown>): unknown => {
      shutdown.$testReset();
      config.$testReset();
      load(values);
      const lines = logger.$testCapture();
      void shutdown.run('test', () => Promise.resolve([]));
      return lines.find((l) => l.message === 'shutting down')?.fields?.['drainDelayMs'];
    };
    const pod = { KUBERNETES_SERVICE_HOST: '10.0.0.1' };
    assert.equal(delayOf({ IS_LOCAL: 'true', DEPLOY_ENV: 'production' }), 0);
    assert.equal(delayOf({ DEPLOY_ENV: 'development' }), 0);
    assert.equal(delayOf({ DEPLOY_ENV: 'development', ...pod }), 5000);
    assert.equal(delayOf({ DEPLOY_ENV: 'production' }), 5000);
    // An environment nobody stated is no developer machine.
    assert.equal(delayOf({}), 5000);
    assert.equal(delayOf({ IS_LOCAL: 'true', INFRA_DRAIN_DELAY_MS: '20' }), 20);
  });

  test('[app-t129] a failed hook or a failed stop ends with 1', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '0' });
    const failed: HookReport = {
      stage: 'shutdown',
      target: 'Db',
      member: 'close',
      durationMs: 1,
      error: new BaseError('closing failed'),
    };
    assert.equal(await shutdown.run('test', () => Promise.resolve([failed])), 1);
    assert.equal(await shutdown.run('test', () => Promise.reject(new BaseError('stop failed'))), 1);
  });

  test('[app-t130] the force exit is counted after the drain delay, so the stop gets all of it', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '100', INFRA_FORCE_EXIT_AFTER_MS: '150' });
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const stop = (): Promise<readonly HookReport[]> =>
      new Promise((resolve) => {
        // Ends 200 ms after the signal: after 150 ms from the signal, before 150 ms from the stop.
        setTimeout(() => {
          resolve([]);
        }, 100);
      });
    assert.equal(await shutdown.run('received SIGTERM', stop), 0);
    assert.equal(exit.mock.calls.length, 0);
  });

  test('[app-t131] a drain need longer than the force exit is warned about once', () => {
    load({ INFRA_DRAIN_DELAY_MS: '5000', INFRA_FORCE_EXIT_AFTER_MS: '10000' });
    const lines = logger.$testCapture();
    shutdown.need('quick', 5_000);
    shutdown.need('scheduler', 60_000);
    shutdown.check();
    shutdown.need('scheduler', 61_000);
    const warned = lines.filter(
      (l) => l.message === 'a drain takes longer than the shutdown allows',
    );
    assert.equal(warned.length, 1);
    testMatch.like(warned[0]?.fields, {
      owner: 'scheduler',
      needMs: 60_000,
      forceExitAfterMs: 10_000,
      fix: testMatch.text(
        /INFRA_FORCE_EXIT_AFTER_MS=65000, LIFECYCLE_STOP_TIMEOUT_MS=65000 .* above 70/,
      ),
    });
  });

  test('[app-t293] a drain need above the stop time of the lifecycle alone is warned about too', () => {
    load({ INFRA_FORCE_EXIT_AFTER_MS: '65000' });
    const lines = logger.$testCapture();
    shutdown.need('scheduler', 60_000);
    const warned = lines.filter((l) => l.level === 'warn');
    assert.equal(warned.length, 1);
    testMatch.like(warned[0]?.fields, {
      stopTimeoutMs: 30_000,
      fix: testMatch.text(/^Set LIFECYCLE_STOP_TIMEOUT_MS=65000 and/),
    });
    shutdown.$testReset();
    config.$testReset();
    load({ INFRA_FORCE_EXIT_AFTER_MS: '65000', LIFECYCLE_STOP_TIMEOUT_MS: '65000' });
    shutdown.need('scheduler', 60_000);
    assert.equal(lines.filter((l) => l.level === 'warn').length, 1);
  });

  test('[app-t294] times that would end a shutdown or fail a check at once are refused at the start', () => {
    for (const key of ['INFRA_FORCE_EXIT_AFTER_MS', 'INFRA_CHECK_TIMEOUT_MS']) {
      for (const value of ['0', '2147483648']) {
        assert.throws(() => {
          load({ [key]: value });
          config.get(InfraConfig);
        }, ConfigLoadError);
        config.$testReset();
      }
    }
  });

  test('[app-t132] a shutdown without a loaded config ends with 1, never rejects', async () => {
    const lines = logger.$testCapture();
    assert.equal(await shutdown.run('received SIGTERM', () => Promise.resolve([])), 1);
    assert.ok(lines.some((l) => l.message === 'shutdown failed'));
  });

  test('[app-t133] the force exit ends the process even when its log line throws', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '0', INFRA_FORCE_EXIT_AFTER_MS: '20' });
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const stop = (): Promise<readonly HookReport[]> =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolve([]);
        }, 60);
      });
    const running = shutdown.run('received SIGTERM', stop);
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

  test('[app-t175] the stop gets the force exit less a margin as its deadline', async () => {
    const given: StopOptions[] = [];
    const stop = (options: StopOptions): Promise<readonly HookReport[]> => {
      given.push(options);
      return Promise.resolve([]);
    };
    for (const forceExitAfterMs of ['10000', '150', '1']) {
      shutdown.$testReset();
      config.$testReset();
      load({ INFRA_DRAIN_DELAY_MS: '0', INFRA_FORCE_EXIT_AFTER_MS: forceExitAfterMs });
      assert.equal(await shutdown.run('received SIGTERM', stop), 0);
    }
    // At most 500 ms, a tenth of a short one; never 0, which the lifecycle refuses.
    testMatch.same(given, [{ deadlineMs: 9500 }, { deadlineMs: 135 }, { deadlineMs: 1 }]);
  });

  test('[app-t176] a hung drain hook ends within the force exit; the shutdown hooks still run, the process is not cut', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '0', INFRA_FORCE_EXIT_AFTER_MS: '400' });
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const calls: string[] = [];
    @Injectable()
    class Store {
      @OnShutdown()
      close(): void {
        calls.push('store closed');
      }
    }
    @Injectable()
    class Consumer {
      // Hangs: without the deadline it would take a hook's time (10 s), past the force exit.
      @OnDrain()
      drain(): Promise<void> {
        return new Promise<void>(() => undefined);
      }
    }
    const lifecycle = new Lifecycle({
      container: new Container({ classes: [Store, Consumer] }),
      registry: new Registry(),
      hookTimeoutMs: 10_000,
    });
    await lifecycle.start();
    const started = Date.now();
    assert.equal(await shutdown.run('received SIGTERM', (o) => lifecycle.stop(o)), 1);
    assert.ok(Date.now() - started < 400);
    testMatch.same(calls, ['store closed']);
    assert.equal(exit.mock.calls.length, 0);
  });
});
