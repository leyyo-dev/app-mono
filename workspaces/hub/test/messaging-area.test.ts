import { afterEach, describe, expect, it } from 'vitest';
import {
  config,
  hub,
  messagingCommandTool,
  systemInfo,
  testResets,
  type MessagingReaderCommand,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { hubAreas } from '@leyyo/app-hub';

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
    config.load({ sources: [testTool.source({ HUB_MESSAGING_COMMANDS: 'testq' })] });
    const central = testTool.transport();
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
