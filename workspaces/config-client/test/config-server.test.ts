import { afterEach, describe, expect, it, vi } from 'vitest';
import { Config, config, ConfigKey, connections, Field, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { configChanges } from '@leyyo/app-config';
import { HttpClient, httpClients, MemoryHttpClientProvider } from '@leyyo/http';
import { configServer } from '@leyyo/app-config-client';
import { ConfigServerMemory } from '@leyyo/app-config-client/testing';

@Config('test.server.Orders', { prefix: 'SRV_TEST_ORDERS', path: 'test.server.orders' })
class OrdersConfig {
  @Field('integer') @ConfigKey() pageSize = 20;
}

afterEach(() => {
  vi.useRealTimers();
  configServer.$testReset();
  configChanges.$testReset();
  connections.$testReset();
  httpClients.$testReset();
  provider.$testClear('http-client');
  config.$testReset();
});

/** A config server in memory behind an HTTP client named `config-server`. */
function serverOf(): ConfigServerMemory {
  const server = new ConfigServerMemory();
  MemoryHttpClientProvider.create().handle(server.handler).attach();
  new HttpClient({
    name: 'config-server',
    baseUrl: 'http://config.test',
    timeoutMs: 1000,
  }).attach();
  return server;
}

describe('[1.1] the start', () => {
  it('[1.1.1] the values of the service and environment are a layer above the others', async () => {
    config.load({ sources: [testTool.source({ SRV_TEST_ORDERS_PAGE_SIZE: '30' }, 'env')] });
    const server = serverOf().set('orders-service', 'prod', {
      version: 4,
      config: { 'test.server.orders': { pageSize: 50 } },
    });
    configServer.use({ client: 'config-server', environment: 'prod', service: 'orders-service' });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(config.get(OrdersConfig).pageSize).toBe(50);
    expect(configServer.version).toBe(4);
    expect(server.asked).toEqual(['orders-service/prod']);
    await lifecycle.stop();
  });

  it('[1.1.2] without the server the service starts below it, and takes its values when it is back', async () => {
    vi.useFakeTimers();
    config.load({ sources: [testTool.source({ SRV_TEST_ORDERS_PAGE_SIZE: '30' }, 'env')] });
    config.onChange(OrdersConfig, 'pageSize');
    const server = serverOf().set('orders-service', 'prod', {
      version: 5,
      config: { 'test.server.orders': { pageSize: 60 } },
    });
    server.isDown = true;
    configServer.use({ client: 'config-server', environment: 'prod', service: 'orders-service' });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    expect(config.get(OrdersConfig).pageSize).toBe(30);
    expect(connections.find('config-server', 'main')).toMatchObject({
      isUp: false,
      isRequired: false,
    });
    server.isDown = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(config.get(OrdersConfig).pageSize).toBe(60);
    expect(configChanges.audit.at(-1)).toMatchObject({
      actor: 'config-server',
      reason: 'the config server is back',
    });
    await lifecycle.stop();
  });

  it('[1.1.3] wrong options are developer errors', () => {
    expect(() => {
      configServer.use({ client: '', environment: 'prod', service: 'x' });
    }).toThrow(expect.objectContaining({ code: 'leyyo.config.server.invalid-options' }));
  });
});
