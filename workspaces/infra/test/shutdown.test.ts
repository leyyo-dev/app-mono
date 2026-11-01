import { afterEach, describe, expect, it } from 'vitest';
import { BaseError, config, type ConfigSource, type HookReport } from '@leyyo/core';
import { health, Shutdown } from '@leyyo/app-infra';

function load(values: Record<string, unknown> = {}): void {
  const source: ConfigSource = {
    name: 'test',
    keys: () => Object.keys(values),
    get: (key) => values[key],
  };
  config.load({ sources: [source] });
}

afterEach(() => {
  config.$testReset();
});

describe('[3.1] graceful shutdown', () => {
  it('[3.1.1] the readiness fails first, the application stops after the drain delay, once', async () => {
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
    expect(shutdown.isRunning).toBe(true);
    expect((await health.check()).reason).toBe('received SIGTERM');
    expect(await first).toBe(0);
    expect(await second).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
    expect(steps).toEqual(['stop DOWN']);
  });

  it('[3.1.2] a failed hook or a failed stop ends with 1', async () => {
    load({ INFRA_DRAIN_DELAY_MS: '0' });
    const failed: HookReport = {
      stage: 'shutdown',
      target: 'Db',
      member: 'close',
      durationMs: 1,
      error: new BaseError('closing failed'),
    };
    expect(await new Shutdown().run('test', () => Promise.resolve([failed]))).toBe(1);
    expect(
      await new Shutdown().run('test', () => Promise.reject(new BaseError('stop failed'))),
    ).toBe(1);
  });
});
