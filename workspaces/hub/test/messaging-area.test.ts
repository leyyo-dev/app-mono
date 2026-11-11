import { afterEach, describe, expect, it } from 'vitest';
import {
  config,
  hub,
  messagingCommandTool,
  systemInfo,
  testResets,
  type ConfigSource,
  type HookTransport,
  type MessagingReaderCommand,
} from '@leyyo/core';
import { hubAreas } from '@leyyo/app-hub';

const source = (values: Record<string, string>): ConfigSource => ({
  name: 'test',
  keys: () => Object.keys(values),
  get: (key) => values[key],
});

/** A transport in memory: what was sent, what was asked, and the channels listened to. */
class FakeTransport implements HookTransport {
  readonly sent: { channel: string; data: object }[] = [];
  readonly asked: string[] = [];
  readonly handlers = new Map<string, (data: unknown) => Promise<void>>();
  answer: unknown = undefined;

  send(channel: string, data: object): Promise<void> {
    this.sent.push({ channel, data });
    return Promise.resolve();
  }

  request<R>(channel: string): Promise<R> {
    this.asked.push(channel);
    return Promise.resolve(this.answer as R);
  }

  consume(
    channel: string,
    handler: (data: unknown) => Promise<void>,
  ): Promise<() => Promise<void>> {
    this.handlers.set(channel, handler);
    return Promise.resolve(() => {
      this.handlers.delete(channel);
      return Promise.resolve();
    });
  }
}

afterEach(async () => {
  await hub.stop();
  await testResets.$testRun();
});

describe('[4.1] reader commands', () => {
  it('[4.1.1] pauses hold only where HUB_MESSAGING_COMMANDS names the area, come again at start and are lifted by a resume', async () => {
    const calls: string[] = [];
    const control = {
      pause: (c: MessagingReaderCommand) => void calls.push(`pause ${c.target ?? '*'}`),
      resume: (c: MessagingReaderCommand) => void calls.push(`resume ${c.target ?? '*'}`),
    };
    messagingCommandTool.register('testq', control);
    hubAreas.messaging();
    messagingCommandTool.register('testoff', control);
    config.load({ sources: [source({ HUB_MESSAGING_COMMANDS: 'testq' })] });
    const central = new FakeTransport();
    central.answer = { readers: [{ source: 'main', target: 'jobs.a' }] };
    hub.use(central);
    await hub.start();
    expect([...central.handlers.keys()].filter((c) => c.startsWith('test'))).toEqual([
      'testq.pause-reader',
      'testq.resume-reader',
    ]);
    expect(central.asked).toContain('testq.paused-readers');
    expect(central.asked).not.toContain('testoff.paused-readers');
    const pause = central.handlers.get('testq.pause-reader');
    const resume = central.handlers.get('testq.resume-reader');
    await pause?.({ source: 'main', target: 'jobs.b', reason: 'downstream is down', by: 'ops' });
    await pause?.({ service: 'another-service', target: 'jobs.c' });
    await pause?.({ target: 7 });
    const reader = { source: 'main', target: 'jobs.b' };
    expect(messagingCommandTool.pauseOf('testq', reader)?.reason).toBe('downstream is down');
    expect(
      messagingCommandTool.matches({ service: systemInfo.serviceName ?? 'unknown' }, reader),
    ).toBe(true);
    await resume?.({ target: 'jobs.b' });
    expect(messagingCommandTool.pauseOf('testq', reader)).toBeUndefined();
    expect(
      messagingCommandTool.pauseOf('testq', { source: 'main', target: 'jobs.a' }),
    ).toBeDefined();
    expect(calls).toEqual(['pause jobs.a', 'pause jobs.b', 'resume jobs.b']);
  });
});
