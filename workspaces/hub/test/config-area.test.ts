import { afterEach, describe, expect, it } from 'vitest';
import {
  Config,
  config,
  ConfigKey,
  Container,
  Field,
  hub,
  Lifecycle,
  Registry,
  Sealed,
  systemInfo,
  type ConfigSource,
  type HookTransport,
} from '@leyyo/core';
import { configChanges } from '@leyyo/app-config';
import { hubAreas } from '@leyyo/app-hub';
import type { ConfigResultsReport } from '@leyyo/app-types';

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
  readonly modes = new Map<string, string | undefined>();
  answer: unknown = undefined;

  send(channel: string, data: object): Promise<void> {
    this.sent.push({ channel, data });
    return Promise.resolve();
  }

  request<R>(channel: string): Promise<R> {
    this.asked.push(channel);
    return this.answer instanceof Error
      ? Promise.reject(this.answer)
      : Promise.resolve(this.answer as R);
  }

  consume(
    channel: string,
    handler: (data: unknown) => Promise<void>,
    options?: { mode?: 'shared' | 'broadcast' },
  ): Promise<() => Promise<void>> {
    this.handlers.set(channel, handler);
    this.modes.set(channel, options?.mode);
    return Promise.resolve(() => {
      this.handlers.delete(channel);
      return Promise.resolve();
    });
  }
}

const lifecycleOf = (): Lifecycle =>
  new Lifecycle({ container: new Container({ classes: [] }), registry: new Registry() });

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
    config.load({ sources: [source({})] });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = new FakeTransport();
    transport.answer = { version: 3, config: { 'test.hub.orders': { pageSize: 30 } } };
    hub.use(transport);
    const lifecycle = lifecycleOf();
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
    config.load({ sources: [source({ HUB_CONFIG_SHOULD_FETCH_ON_START: 'false' })] });
    const transport = new FakeTransport();
    hub.use(transport);
    const lifecycle = lifecycleOf();
    await lifecycle.start();
    expect(transport.asked.filter((c) => c.startsWith('config.'))).toEqual([]);
    await lifecycle.stop();
  });

  it('[3.1.3] a change carries who made it; every pod tells the result of every section', async () => {
    config.load({ sources: [source({})] });
    config.onChange(OrdersConfig, 'pageSize');
    const transport = new FakeTransport();
    transport.answer = { version: 1 };
    hub.use(transport);
    const lifecycle = lifecycleOf();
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
});
