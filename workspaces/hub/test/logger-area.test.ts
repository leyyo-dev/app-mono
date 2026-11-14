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
    config.load({ sources: [testTool.source()] });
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
    config.load({ sources: [testTool.source({ HUB_LOGGER_SHOULD_FETCH_ON_START: 'false' })] });
    const transport = testTool.transport();
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(transport.asked.filter((c) => c.startsWith('logger.'))).toEqual([]);
    await lifecycle.stop();
    hub.$testReset();
    config.load({ sources: [testTool.source()] });
    const down = testTool.transport();
    down.answer = new Error('hub down');
    hub.use(down);
    const again = testTool.lifecycle();
    await again.start();
    expect(down.asked.filter((c) => c.startsWith('logger.'))).toEqual(['logger.levels']);
    expect(again.state).toBe('running');
    await again.stop();
  });
});
