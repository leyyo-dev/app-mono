import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  auditSignal,
  type AuditSignalEvent,
  Config,
  config,
  ConfigKey,
  Field,
  hub,
  hubSigning,
  Sealed,
  systemInfo,
  logger,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { configChanges } from '@leyyo/app-config';
import { hubAreas } from '@leyyo/app-hub';
import type { ConfigResultsReport } from '@leyyo/app-types';

@Config('test.hub.Orders', { prefix: 'HUB_TEST_ORDERS', path: 'test.hub.orders' })
class OrdersConfig {
  @Field('leyyo.core.Integer')
  @ConfigKey()
  pageSize = 20;
  @Field('leyyo.core.PlainText')
  @ConfigKey()
  @Sealed()
  url = 'http://orders';
}

hubAreas.config(configChanges);
hubAreas.errors();

afterEach(async () => {
  await hub.stop();
  hubAreas.$testReset();
  hub.$testReset();
  configChanges.$testReset();
  config.$testReset();
});

describe('the config area of the hub', () => {
  test('[app-t77] declares the schema, takes its state at start, then applies newer changes', async () => {
    const records = logger.$testCapture();
    config.load({ sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true' })] });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = MemoryHub.create();
    transport.answer('config.values', () => ({
      version: 3,
      config: { 'test.hub.orders': { pageSize: 30 } },
    }));
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    assert.equal(transport.consumed.get('config.values-changed'), 'broadcast');
    testMatch.same(
      transport.asked.map((a) => a.channel).filter((c) => c.startsWith('config.')),
      ['config.values'],
    );
    assert.equal(config.get(OrdersConfig).pageSize, 30);
    const declared = transport.sent.find((s) => s.channel === 'config.declared')?.data as {
      config: { name: string; fields: { field: string; isSealed: boolean; isOpen: boolean }[] }[];
    };
    testMatch.like(declared.config.find((s) => s.name === 'test.hub.orders')?.fields, [
      { field: 'pageSize', isSealed: false, isOpen: true },
      { field: 'url', isSealed: true, isOpen: false },
    ]);
    // An older version and another service are skipped; a sealed field is dropped.
    await transport.publish('config.values-changed', {
      version: 2,
      config: { 'test.hub.orders': { pageSize: 1 } },
    });
    await transport.publish('config.values-changed', {
      version: 4,
      service: 'other',
      config: { 'test.hub.orders': { pageSize: 1 } },
    });
    assert.equal(config.get(OrdersConfig).pageSize, 30);
    await transport.publish('config.values-changed', {
      version: 5,
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      config: { 'test.hub.orders': { pageSize: 40, url: 'http://other' } },
    });
    testMatch.like(config.get(OrdersConfig), { pageSize: 40, url: 'http://orders' });
    assert.equal(
      records.findLast((r) => r.message === 'changed while running')?.fields?.['actor'],
      'hub',
    );
    await transport.publish('config.values-changed', 'not values');
    await lifecycle.stop();
    assert.equal(transport.consumed.size, 0);
  });

  test('[app-t78] with HUB_CONFIG_SHOULD_FETCH_ON_START off the pod starts with its own values', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_CONFIG_SHOULD_FETCH_ON_START: 'false',
          HUB_CONFIG_CAN_CHANGE: 'true',
        }),
      ],
    });
    const transport = MemoryHub.create();
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    testMatch.same(
      transport.asked.map((a) => a.channel).filter((c) => c.startsWith('config.')),
      [],
    );
    await lifecycle.stop();
  });

  test('[app-t79] a change carries who made it; every pod tells the result of every section', async () => {
    const records = logger.$testCapture();
    config.load({ sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true' })] });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = MemoryHub.create();
    transport.answer('config.values', () => ({ version: 1 }));
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    await transport.publish('config.values-changed', {
      version: 2,
      actor: 'ada',
      reason: 'more rows',
      config: { 'test.hub.orders': { pageSize: 50 }, 'test.hub.none': { x: 1 } },
    });
    testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
      actor: 'ada',
      reason: 'more rows',
    });
    const report = transport.sent.find((s) => s.channel === 'config.results')?.data as
      ConfigResultsReport | undefined;
    testMatch.like(report, { version: 2, pod: systemInfo.instance });
    testMatch.same(report?.results, [
      { kind: 'config', section: 'test.hub.orders', outcome: 'applied' },
      {
        kind: 'config',
        section: 'test.hub.none',
        outcome: 'refused',
        error: 'ConfigChangeRefusedError',
        message: testMatch.anyOf(String),
      },
    ]);
    await transport.publish('config.values-changed', { version: 3, actor: 7, config: {} });
    assert.equal(transport.sent.filter((s) => s.channel === 'config.results').length, 1);
    await lifecycle.stop();
  });

  test('[app-t80] values whose sections are not objects are skipped; a list is no object', async () => {
    config.load({ sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true' })] });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = MemoryHub.create();
    transport.answer('config.values', () => ({ version: 1 }));
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    onTestFinished(async () => {
      await lifecycle.stop();
    });
    await lifecycle.start();
    await transport.publish('config.values-changed', { version: 2, config: [{ pageSize: 60 }] });
    await transport.publish('config.values-changed', {
      version: 3,
      config: { 'test.hub.orders': [60] },
    });
    await transport.publish('config.values-changed', {
      version: 4,
      config: { 'test.hub.orders': { pageSize: 60 } },
      reason: 7,
    });
    assert.equal(config.get(OrdersConfig).pageSize, 20);
    await transport.publish('config.values-changed', {
      version: 5,
      config: { 'test.hub.orders': { pageSize: 60 } },
    });
    assert.equal(config.get(OrdersConfig).pageSize, 60);
  });

  test('[app-t81] off by default: the values channel is not listened to and the state not asked', async () => {
    config.load({ sources: [testTool.source()] });
    const transport = MemoryHub.create();
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    onTestFinished(async () => {
      await lifecycle.stop();
    });
    await lifecycle.start();
    assert.equal(transport.consumed.has('config.values-changed'), false);
    testMatch.same(
      transport.asked.map((a) => a.channel).filter((c) => c.startsWith('config.')),
      [],
    );
    assert.equal(
      transport.sent.some((s) => s.channel === 'config.declared'),
      true,
    );
  });

  test('[app-t82] with HUB_REPORT_KEY the results go up signed, and the central side opens them', async () => {
    const key = 'k'.repeat(32);
    config.load({
      sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true', HUB_REPORT_KEY: key })],
    });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = MemoryHub.create();
    transport.answer('config.values', () => ({ version: 1 }));
    hub.use(transport.transport());
    const lifecycle = testTool.lifecycle();
    onTestFinished(async () => {
      await lifecycle.stop();
      hubSigning.$testReset();
    });
    await lifecycle.start();
    await transport.publish('config.values-changed', {
      version: 2,
      config: { 'test.hub.orders': { pageSize: 70 } },
    });
    const sent = transport.sent.find((s) => s.channel === 'config.results')?.data as
      object | undefined;
    assert.ok(sent !== undefined && '$signature' in sent);
    const opened = await hubSigning.openReport('config.results', sent);
    assert.equal(opened.ok, true);
    testMatch.like(opened.data, { version: 2 });
    // Opened as another channel, the signature does not hold.
    assert.equal((await hubSigning.openReport('errors.raised', sent)).ok, false);
  });

  test('[app-t306] changes that arrive in the opposite order leave the newest value', async () => {
    config.load({ sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true' })] });
    config.onChange(OrdersConfig, 'pageSize');
    const central = MemoryHub.create();
    central.answer('config.values', () => ({ version: 1 }));
    hub.use(central.transport());
    await hub.start();
    central.hold();
    for (const [version, pageSize] of [
      [2, 82],
      [3, 83],
    ]) {
      await central.publish('config.values-changed', {
        version,
        config: { 'test.hub.orders': { pageSize } },
      });
    }
    assert.equal(await central.release('reversed'), 2);
    assert.equal(config.get(OrdersConfig).pageSize, 83);
  });

  test('[app-t305] an audit trail is told the names of what the hub changed, who and why, never a value', async () => {
    config.load({
      sources: [testTool.source({ HUB_CONFIG_CAN_CHANGE: 'true', HUB_ERRORS_CAN_WATCH: 'true' })],
    });
    config.onChange(OrdersConfig, 'pageSize');
    const told: AuditSignalEvent[] = [];
    onTestFinished(auditSignal.listen({ name: 'test', report: (e) => told.push(e) }));
    const transport = MemoryHub.create();
    hub.use(transport.transport());
    await testTool.lifecycle().start();
    await transport.publish('config.values-changed', {
      version: 4,
      actor: 'selin',
      reason: 'a slow list',
      config: { 'test.hub.orders': { pageSize: 73 } },
    });
    await transport.publish('errors.watch-changed', { version: 4, on: ['velo.Broken'] });
    testMatch.same(told, [
      {
        action: 'config.change',
        kind: 'configure',
        fields: ['test.hub.orders.pageSize'],
        user: 'selin',
        reason: 'a slow list',
      },
      { action: 'error-watch.change', kind: 'configure', fields: ['velo.Broken'] },
    ]);
  });
});
