import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, hub, logger, systemInfo } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { hubAreas, LoggerArea, type CallLevelData } from '@leyyo/app-hub';
import { logLevels } from '@leyyo/log-levels';

// The logger area feeds the OTA layer of the levels package.
logLevels.install();
hubAreas.logger(logLevels);

afterEach(async () => {
  await hub.stop();
  logLevels.resetLevels('ota');
  hubAreas.$testReset();
  hub.$testReset();
});

describe('the logger area of the hub', () => {
  test('[app-t94] the logger area listens, takes its state, then declares its loggers', async () => {
    config.load({ sources: [testTool.source({ HUB_LOGGER_CAN_SET_LEVELS: 'true' })] });
    logger.named('test.hub.Orders').isEnabled('info');
    const transport = MemoryHub.create();
    transport.answer('logger.levels', () => ({
      version: 3,
      levels: { 'test.hub.Orders': 'debug' },
    }));
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    assert.equal(transport.consumed.get('logger.levels-changed'), 'broadcast');
    testMatch.same(
      transport.asked.map((a) => a.channel).filter((c) => c.startsWith('logger.')),
      ['logger.levels'],
    );
    testMatch.like(logLevels.match('test.hub.Orders'), { level: 'debug', source: 'ota' });
    const declared = transport.sent.find((s) => s.channel === 'logger.declared')?.data as {
      loggers: string[];
      serviceVersion?: string;
    };
    assert.ok(declared.loggers.includes('test.hub.Orders'));
    assert.equal(declared.serviceVersion, systemInfo.version);
    // A change comes down: an older version and another service are skipped.
    await transport.publish('logger.levels-changed', {
      version: 2,
      levels: { 'test.hub.Orders': 'error' },
    });
    await transport.publish('logger.levels-changed', {
      version: 4,
      service: 'other',
      levels: { 'test.hub.Orders': 'error' },
    });
    assert.equal(logLevels.match('test.hub.Orders').level, 'debug');
    await transport.publish('logger.levels-changed', {
      version: 5,
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      levels: { 'test.hub.Orders': 'warn' },
    });
    assert.equal(logLevels.match('test.hub.Orders').level, 'warn');
    await transport.publish('logger.levels-changed', 'not levels');
    await lifecycle.stop();
    assert.equal(transport.consumed.size, 0);
  });

  test('[app-t95] with HUB_LOGGER_SHOULD_FETCH_ON_START off, or the hub down, the pod starts with its own levels', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_LOGGER_SHOULD_FETCH_ON_START: 'false',
          HUB_LOGGER_CAN_SET_LEVELS: 'true',
        }),
      ],
    });
    const transport = MemoryHub.create();
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    testMatch.same(
      transport.asked.map((a) => a.channel).filter((c) => c.startsWith('logger.')),
      [],
    );
    await lifecycle.stop();
    hub.$testReset();
    config.load({ sources: [testTool.source({ HUB_LOGGER_CAN_SET_LEVELS: 'true' })] });
    const down = MemoryHub.create();
    down.isDown = true;
    hub.use(down.transport());
    const again = testTool.lifecycle();
    await again.start();
    assert.equal(down.consumed.size, 0);
    assert.equal(again.state, 'running');
    await again.stop();
  });

  test('[app-t96] a version that is no safe whole number is skipped; an older one is logged', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_LOGGER_SHOULD_FETCH_ON_START: 'false',
          HUB_LOGGER_CAN_SET_LEVELS: 'true',
        }),
      ],
    });
    logger.named('test.hub.Payments').isEnabled('info');
    const transport = testTool.transport();
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    const levelsChanged = transport.handlers.get('logger.levels-changed');
    const lines = logger.$testCapture();
    // `JSON.parse('1e400')` is Infinity: one such message would block every later change.
    for (const version of [Number.POSITIVE_INFINITY, Number.NaN, 1e308, -1, 1.5]) {
      await levelsChanged?.({ version, levels: { 'test.hub.Payments': 'error' } });
    }
    assert.notEqual(logLevels.match('test.hub.Payments').source, 'ota');
    await levelsChanged?.({ version: 7, levels: { 'test.hub.Payments': 'warn' } });
    assert.equal(logLevels.match('test.hub.Payments').level, 'warn');
    await levelsChanged?.({ version: 7, levels: { 'test.hub.Payments': 'debug' } });
    await levelsChanged?.({ version: 3, levels: { 'test.hub.Payments': 'debug' } });
    assert.equal(logLevels.match('test.hub.Payments').level, 'warn');
    const older = lines.filter((l) => l.message === 'an older version of the hub is skipped');
    testMatch.same(
      older.map((l) => l.fields),
      [{ area: 'logger', version: 3, applied: 7 }],
    );
    await lifecycle.stop();
  });

  test('[app-t97] off by default: the levels channel is not listened to and the state not asked', async () => {
    config.load({ sources: [testTool.source()] });
    const transport = MemoryHub.create();
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    assert.equal(transport.consumed.has('logger.levels-changed'), false);
    testMatch.same(
      transport.asked.map((a) => a.channel).filter((c) => c.startsWith('logger.')),
      [],
    );
    assert.equal(
      transport.sent.some((s) => s.channel === 'logger.declared'),
      true,
    );
    await lifecycle.stop();
  });

  test('[app-t98] a change is audited before it applies, through a logger OTA never reaches', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_LOGGER_SHOULD_FETCH_ON_START: 'false',
          HUB_LOGGER_CAN_SET_LEVELS: 'true',
        }),
      ],
    });
    const transport = MemoryHub.create();
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    const lines = logger.$testCapture();
    // Written before it applies: the change that silences everything is still seen. That the
    // lines after it are seen too is the part of @leyyo/log-levels (OTA never reaches
    // `leyyo.audit.*`), tested there.
    await transport.publish('logger.levels-changed', {
      version: 1,
      levels: { '*': 'silent' },
      reason: 'quiet',
    });
    const audited = lines.filter((l) => l.message === 'log levels change from the hub');
    testMatch.same(
      audited.map((l) => [l.logger, l.level, l.tags, l.fields?.['version']]),
      [['leyyo.audit.hub', 'warn', ['audit'], 1]],
    );
    testMatch.like(audited[0]?.fields, { levels: { '*': 'silent' }, reason: 'quiet' });
    await lifecycle.stop();
  });

  test('[app-t203] the call rules of the hub go to the OTA layer like the name rules; a change without them keeps them', async () => {
    config.load({ sources: [testTool.source({ HUB_LOGGER_CAN_SET_LEVELS: 'true' })] });
    const calls: string[] = [];
    const area = new LoggerArea({
      resetLevels: (layer) => calls.push(`reset ${layer}`),
      ota: {
        setLevels: (patch, change) => {
          calls.push(`levels ${JSON.stringify(patch)} ${change.reason ?? ''}`);
          return [];
        },
        setCallLevels: (rules: readonly CallLevelData[], change) => {
          calls.push(`calls ${JSON.stringify(rules)} ${change.reason ?? ''}`);
          return [];
        },
      },
    }).area();
    const lines = logger.$testCapture();
    const rule = { when: { tenant: '42' }, level: 'debug', ttlMs: 60_000, sample: 0.1 };
    await area.resync?.apply({ version: 1, levels: { '*': 'info' }, callLevels: [rule] });
    const changed = area.channels?.[0];
    await changed?.apply({ version: 2, callLevels: [], reason: 'done' });
    await changed?.apply({ version: 3, levels: { 'test.hub.X': 'warn' } });
    await changed?.apply({ version: 4, callLevels: 'not a list' });
    await changed?.apply({ version: 5 });
    testMatch.same(calls, [
      'reset ota',
      'levels {"*":"info"} the state at start',
      `calls ${JSON.stringify([rule])} the state at start`,
      'calls [] done',
      'levels {"test.hub.X":"warn"} ',
    ]);
    // The audit line counts the call rules; the levels package writes them, pii values hashed.
    testMatch.like(lines.find((l) => l.message === 'log levels change from the hub')?.fields, {
      version: 1,
      callLevels: 1,
    });
  });

  test('[app-t211] a version whose levels fail to apply is not marked: the same version applies when it comes again', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_LOGGER_SHOULD_FETCH_ON_START: 'false',
          HUB_LOGGER_CAN_SET_LEVELS: 'true',
        }),
      ],
    });
    logger.named('test.hub.Refunds').isEnabled('info');
    const transport = MemoryHub.create();
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    const setLevels = logLevels.ota.setLevels.bind(logLevels.ota);
    let shouldFail = true;
    logLevels.ota.setLevels = (levels, change) => {
      if (shouldFail) {
        shouldFail = false;
        throw new TypeError('the levels package is not ready');
      }
      return setLevels(levels, change);
    };
    try {
      await Promise.resolve(
        transport.publish('logger.levels-changed', {
          version: 5,
          levels: { 'test.hub.Refunds': 'warn' },
        }),
      ).catch(() => undefined);
      await transport.publish('logger.levels-changed', {
        version: 5,
        levels: { 'test.hub.Refunds': 'warn' },
      });
      assert.equal(logLevels.match('test.hub.Refunds').level, 'warn');
    } finally {
      logLevels.ota.setLevels = setLevels;
      await lifecycle.stop();
    }
  });

  test('[app-t304] a level with an end and a call rule for some loggers reach the levels package; the state at start brings no ended rule back', async () => {
    config.load({ sources: [testTool.source({ HUB_LOGGER_CAN_SET_LEVELS: 'true' })] });
    const area = new LoggerArea(logLevels).area();
    const now = Date.now();
    await area.resync?.apply({
      version: 1,
      levels: {
        'test.hub.Ending': { level: 'debug', expiresAt: now + 60_000 },
        'test.hub.Ended': { level: 'debug', expiresAt: now - 1 },
      },
    });
    assert.equal(logLevels.match('test.hub.Ending').source, 'ota');
    assert.notEqual(logLevels.match('test.hub.Ended').source, 'ota');
    testMatch.like(
      logLevels.levels().find((r) => r.key === 'test.hub.Ending'),
      { expiresAt: now + 60_000 },
    );
  });
});
