import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  hub,
  messagingCommandTool,
  systemInfo,
  testResets,
  type MessagingReaderCommand,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { hubAreas } from '@leyyo/app-hub';

afterEach(async () => {
  await hub.stop();
  await testResets.$testRun();
});

describe('reader commands', () => {
  test('[app-t99] pauses hold only where HUB_MESSAGING_COMMANDS names the area, come again at start and are lifted by a resume', async () => {
    const calls: string[] = [];
    const control = {
      pause: (c: MessagingReaderCommand) => void calls.push(`pause ${c.target ?? '*'}`),
      resume: (c: MessagingReaderCommand) => void calls.push(`resume ${c.target ?? '*'}`),
    };
    messagingCommandTool.register('testq', control);
    hubAreas.messaging();
    messagingCommandTool.register('testoff', control);
    config.load({ sources: [testTool.source({ HUB_MESSAGING_COMMANDS: 'testq' })] });
    const central = MemoryHub.create();
    central.answer('testq.paused-readers', () => ({
      readers: [{ source: 'main', target: 'jobs.a' }],
    }));
    hub.use(central.transport());
    await hub.start();
    testMatch.same(
      [...central.consumed.keys()].filter((c) => c.startsWith('test')),
      ['testq.pause-reader', 'testq.resume-reader'],
    );
    assert.ok(central.asked.some((a) => a.channel === 'testq.paused-readers'));
    assert.ok(!central.asked.some((a) => a.channel === 'testoff.paused-readers'));
    await central.publish('testq.pause-reader', {
      source: 'main',
      target: 'jobs.b',
      reason: 'downstream is down',
      by: 'ops',
    });
    await central.publish('testq.pause-reader', { service: 'another-service', target: 'jobs.c' });
    await central.publish('testq.pause-reader', { target: 7 });
    const reader = { source: 'main', target: 'jobs.b' };
    assert.equal(messagingCommandTool.pauseOf('testq', reader)?.reason, 'downstream is down');
    assert.equal(
      messagingCommandTool.matches({ service: systemInfo.serviceName ?? 'unknown' }, reader),
      true,
    );
    await central.publish('testq.resume-reader', { target: 'jobs.b' });
    assert.equal(messagingCommandTool.pauseOf('testq', reader), undefined);
    assert.notEqual(
      messagingCommandTool.pauseOf('testq', { source: 'main', target: 'jobs.a' }),
      undefined,
    );
    testMatch.same(calls, ['pause jobs.a', 'pause jobs.b', 'resume jobs.b']);
  });
});
