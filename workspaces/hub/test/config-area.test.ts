import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { Config, config, ConfigKey, Field, hub, Sealed, systemInfo } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { configChanges } from '@leyyo/app-config';
import { hubAreas } from '@leyyo/app-hub';
import type { ConfigResultsReport } from '@leyyo/app-types';

@Config('test.hub.Orders', { prefix: 'HUB_TEST_ORDERS', path: 'test.hub.orders' })
class OrdersConfig {
  @Field('integer') @ConfigKey() pageSize = 20;
  @Field('text') @ConfigKey() @Sealed() url = 'http://orders';
}

hubAreas.config(configChanges);

afterEach(async () => {
  await hub.stop();
  hubAreas.$testReset();
  hub.$testReset();
  configChanges.$testReset();
  config.$testReset();
});

describe('[3.1] the config area of the hub', () => {
  it('[3.1.1] declares the schema, takes its state at start, then applies newer changes', async () => {
    config.load({ sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true' })] });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = testTool.transport();
    transport.answer = { version: 3, config: { 'test.hub.orders': { pageSize: 30 } } };
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(transport.modes.get('config.values-changed')).toBe('broadcast');
    expect(transport.asked.filter((c) => c.startsWith('config.'))).toEqual(['config.values']);
    expect(config.get(OrdersConfig).pageSize).toBe(30);
    const declared = transport.sent.find((s) => s.channel === 'config.declared')?.data as {
      config: { name: string; fields: { field: string; isSealed: boolean; isOpen: boolean }[] }[];
    };
    expect(declared.config.find((s) => s.name === 'test.hub.orders')?.fields).toMatchObject([
      { field: 'pageSize', isSealed: false, isOpen: true },
      { field: 'url', isSealed: true, isOpen: false },
    ]);
    const changed = transport.handlers.get('config.values-changed');
    // An older version and another service are skipped; a sealed field is dropped.
    await changed?.({ version: 2, config: { 'test.hub.orders': { pageSize: 1 } } });
    await changed?.({
      version: 4,
      service: 'other',
      config: { 'test.hub.orders': { pageSize: 1 } },
    });
    expect(config.get(OrdersConfig).pageSize).toBe(30);
    await changed?.({
      version: 5,
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      config: { 'test.hub.orders': { pageSize: 40, url: 'http://other' } },
    });
    expect(config.get(OrdersConfig)).toMatchObject({ pageSize: 40, url: 'http://orders' });
    expect(configChanges.audit.at(-1)?.actor).toBe('hub');
    await changed?.('not values');
    await lifecycle.stop();
    expect(transport.handlers.size).toBe(0);
  });

  it('[3.1.2] with HUB_CONFIG_SHOULD_FETCH_ON_START off the pod starts with its own values', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_CONFIG_SHOULD_FETCH_ON_START: 'false',
          HUB_CONFIG_CAN_CHANGE: 'true',
        }),
      ],
    });
    const transport = testTool.transport();
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(transport.asked.filter((c) => c.startsWith('config.'))).toEqual([]);
    await lifecycle.stop();
  });

  it('[3.1.3] a change carries who made it; every pod tells the result of every section', async () => {
    config.load({ sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true' })] });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = testTool.transport();
    transport.answer = { version: 1 };
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    const changed = transport.handlers.get('config.values-changed');
    await changed?.({
      version: 2,
      actor: 'ada',
      reason: 'more rows',
      config: { 'test.hub.orders': { pageSize: 50 }, 'test.hub.none': { x: 1 } },
    });
    expect(configChanges.audit.at(-1)).toMatchObject({ actor: 'ada', reason: 'more rows' });
    const report = transport.sent.find((s) => s.channel === 'config.results')?.data as
      ConfigResultsReport | undefined;
    expect(report).toMatchObject({ version: 2, pod: systemInfo.hostname });
    expect(report?.results).toEqual([
      { kind: 'config', section: 'test.hub.orders', outcome: 'applied' },
      {
        kind: 'config',
        section: 'test.hub.none',
        outcome: 'refused',
        error: 'ConfigChangeRefusedError',
        message: expect.any(String) as string,
      },
    ]);
    await changed?.({ version: 3, actor: 7, config: {} });
    expect(transport.sent.filter((s) => s.channel === 'config.results')).toHaveLength(1);
    await lifecycle.stop();
  });

  it('[3.1.4] values whose sections are not objects are skipped; a list is no object', async () => {
    config.load({ sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true' })] });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = testTool.transport();
    transport.answer = { version: 1 };
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    onTestFinished(async () => {
      await lifecycle.stop();
    });
    await lifecycle.start();
    const changed = transport.handlers.get('config.values-changed');
    await changed?.({ version: 2, config: [{ pageSize: 60 }] });
    await changed?.({ version: 3, config: { 'test.hub.orders': [60] } });
    await changed?.({ version: 4, config: { 'test.hub.orders': { pageSize: 60 } }, reason: 7 });
    expect(config.get(OrdersConfig).pageSize).toBe(20);
    await changed?.({ version: 5, config: { 'test.hub.orders': { pageSize: 60 } } });
    expect(config.get(OrdersConfig).pageSize).toBe(60);
  });

  it('[3.1.5] off by default: the values channel is not listened to and the state not asked', async () => {
    config.load({ sources: [testTool.source()] });
    const transport = testTool.transport();
    hub.use(transport);
    const lifecycle = testTool.lifecycle();
    onTestFinished(async () => {
      await lifecycle.stop();
    });
    await lifecycle.start();
    expect(transport.handlers.has('config.values-changed')).toBe(false);
    expect(transport.asked.filter((c) => c.startsWith('config.'))).toEqual([]);
    expect(transport.sent.some((s) => s.channel === 'config.declared')).toBe(true);
  });
});
