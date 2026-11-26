import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  isolateProcessHost,
  logger,
  processHost,
  testResets,
  type ProcessHost,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { InfraHost, serviceInfoReader } from '@leyyo/app-infra';

/** A process host that records the signals it is given and the exits it is asked for. */
function fakeHost(): ProcessHost & {
  readonly exits: number[];
  readonly signals: Map<string, () => void>;
} {
  const signals = new Map<string, () => void>();
  const exits: number[] = [];
  return {
    name: 'fake',
    hasSignals: true,
    exits,
    signals,
    onSignal: (signal, listener) => {
      signals.set(signal, listener);
      return () => {
        signals.delete(signal);
      };
    },
    hasSignalListener: () => false,
    exit: (code) => {
      exits.push(code);
    },
    onFatal: () => () => undefined,
    uptimeSeconds: () => 42.4,
  };
}

afterEach(async () => {
  await testResets.$testRun();
});

describe('process host', () => {
  test('[app-t161] the infra host takes the signals and exits through the process host of core', async () => {
    config.load({ sources: [testTool.source({ INFRA_DRAIN_DELAY_MS: '0' })] });
    const host = fakeHost();
    processHost.use(host);
    const infra = new InfraHost();
    infra.start();
    testMatch.same([...host.signals.keys()], ['SIGTERM', 'SIGINT']);
    // The global lifecycle never started here, so its stop fails and the exit code is 1.
    const lines = logger.$testCapture();
    host.signals.get('SIGTERM')?.();
    await testTool.until(() => host.exits.length > 0);
    testMatch.same(host.exits, [1]);
    assert.equal(
      lines.some((l) => l.message === 'shutdown failed'),
      true,
    );
    infra.stop();
    assert.equal(host.signals.size, 0);
  });

  test('[app-t162] the uptime of /infra/info comes from the process host; an isolate takes no signal', () => {
    processHost.use(fakeHost());
    assert.equal(serviceInfoReader.read().uptimeSeconds, 42);
    processHost.use(isolateProcessHost);
    config.load({ sources: [testTool.source({})] });
    const infra = new InfraHost();
    infra.start();
    assert.equal(processHost.hasSignalListener('SIGTERM'), false);
    infra.stop();
  });
});
