import { afterEach, describe, expect, it } from 'vitest';
import { config, hub, logger, systemInfo } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { hubAreas } from '@leyyo/app-hub';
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

describe('[2.1] the logger area of the hub', () => {
  it('[2.1.1] the logger area listens, takes its state, then declares its loggers', async () => {
    config.load({ sources: [testTool.source({ HUB_LOGGER_CAN_SET_LEVELS: 'true' })] });
    logger.named('test.hub.Orders').isEnabled('info');
    const transport = testTool.transport();
    transport.answer = { version: 3, levels: { 'test.hub.Orders': 'debug' } };
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(transport.modes.get('logger.levels-changed')).toBe('broadcast');
    expect(transport.asked.filter((c) => c.startsWith('logger.'))).toEqual(['logger.levels']);
    expect(logLevels.match('test.hub.Orders')).toMatchObject({ level: 'debug', source: 'ota' });
    const declared = transport.sent.find((s) => s.channel === 'logger.declared')?.data as {
      loggers: string[];
      serviceVersion?: string;
    };
    expect(declared.loggers).toContain('test.hub.Orders');
    expect(declared.serviceVersion).toBe(systemInfo.version);
    // A change comes down: an older version and another service are skipped.
    const levelsChanged = transport.handlers.get('logger.levels-changed');
    await levelsChanged?.({ version: 2, levels: { 'test.hub.Orders': 'error' } });
    await levelsChanged?.({ version: 4, service: 'other', levels: { 'test.hub.Orders': 'error' } });
    expect(logLevels.match('test.hub.Orders').level).toBe('debug');
    await levelsChanged?.({
      version: 5,
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      levels: { 'test.hub.Orders': 'warn' },
    });
    expect(logLevels.match('test.hub.Orders').level).toBe('warn');
    await levelsChanged?.('not levels');
    await lifecycle.stop();
    expect(transport.handlers.size).toBe(0);
  });

  it('[2.1.2] with HUB_LOGGER_SHOULD_FETCH_ON_START off, or the hub down, the pod starts with its own levels', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_LOGGER_SHOULD_FETCH_ON_START: 'false',
          HUB_LOGGER_CAN_SET_LEVELS: 'true',
        }),
      ],
    });
    const transport = testTool.transport();
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(transport.asked.filter((c) => c.startsWith('logger.'))).toEqual([]);
    await lifecycle.stop();
    hub.$testReset();
    config.load({ sources: [testTool.source({ HUB_LOGGER_CAN_SET_LEVELS: 'true' })] });
    const down = testTool.transport();
    down.answer = new Error('hub down');
    hub.use(down);
    const again = testTool.lifecycle();
    await again.start();
    expect(down.asked.filter((c) => c.startsWith('logger.'))).toEqual(['logger.levels']);
    expect(again.state).toBe('running');
    await again.stop();
  });

  it('[2.1.3] a version that is no safe whole number is skipped; an older one is logged', async () => {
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
    expect(logLevels.match('test.hub.Payments').source).not.toBe('ota');
    await levelsChanged?.({ version: 7, levels: { 'test.hub.Payments': 'warn' } });
    expect(logLevels.match('test.hub.Payments').level).toBe('warn');
    await levelsChanged?.({ version: 7, levels: { 'test.hub.Payments': 'debug' } });
    await levelsChanged?.({ version: 3, levels: { 'test.hub.Payments': 'debug' } });
    expect(logLevels.match('test.hub.Payments').level).toBe('warn');
    const older = lines.filter((l) => l.message === 'an older version of the hub is skipped');
    expect(older.map((l) => l.fields)).toEqual([{ area: 'logger', version: 3, applied: 7 }]);
    await lifecycle.stop();
  });

  it('[2.1.4] off by default: the levels channel is not listened to and the state not asked', async () => {
    config.load({ sources: [testTool.source()] });
    const transport = testTool.transport();
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(transport.handlers.has('logger.levels-changed')).toBe(false);
    expect(transport.asked.filter((c) => c.startsWith('logger.'))).toEqual([]);
    expect(transport.sent.some((s) => s.channel === 'logger.declared')).toBe(true);
    await lifecycle.stop();
  });

  it('[2.1.5] a change is audited before it applies, through a logger OTA never reaches', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_LOGGER_SHOULD_FETCH_ON_START: 'false',
          HUB_LOGGER_CAN_SET_LEVELS: 'true',
        }),
      ],
    });
    const transport = testTool.transport();
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    const lines = logger.$testCapture();
    const levelsChanged = transport.handlers.get('logger.levels-changed');
    // Written before it applies: the change that silences everything is still seen. That the
    // lines after it are seen too is the part of @leyyo/log-levels (OTA never reaches
    // `leyyo.audit.*`), tested there.
    await levelsChanged?.({ version: 1, levels: { '*': 'silent' }, reason: 'quiet' });
    const audited = lines.filter((l) => l.message === 'log levels change from the hub');
    expect(audited.map((l) => [l.logger, l.level, l.tags, l.fields?.['version']])).toEqual([
      ['leyyo.audit.hub', 'warn', ['audit'], 1],
    ]);
    expect(audited[0]?.fields).toMatchObject({ levels: { '*': 'silent' }, reason: 'quiet' });
    await lifecycle.stop();
  });
});
