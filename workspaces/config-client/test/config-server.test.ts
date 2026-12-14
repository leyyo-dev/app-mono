import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, ConfigKey, connections, Field, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { configChanges } from '@leyyo/app-config';
import { HttpClient, httpClients } from '@leyyo/http';
import { MemoryHttpClientProvider } from '@leyyo/http/testing';
import { configServer } from '@leyyo/app-config-client';
import { ConfigServerMemory } from '@leyyo/app-config-client/testing';

@Config('test.server.Orders', { prefix: 'SRV_TEST_ORDERS', path: 'test.server.orders' })
class OrdersConfig {
  @Field('leyyo.core.Integer')
  @ConfigKey()
  pageSize = 20;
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
    baseUrl: 'https://config.test',
    timeoutMs: 1000,
  }).attach();
  return server;
}

describe('the start', () => {
  test('[app-t47] the values of the service and environment are a layer above the others', async () => {
    config.load({ sources: [testTool.source({ SRV_TEST_ORDERS_PAGE_SIZE: '30' }, 'env')] });
    const server = serverOf().set('orders-service', 'prod', {
      version: 4,
      config: { 'test.server.orders': { pageSize: 50 } },
    });
    configServer.use({ client: 'config-server', environment: 'prod', service: 'orders-service' });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    assert.equal(config.get(OrdersConfig).pageSize, 50);
    assert.equal(configServer.version, 4);
    testMatch.same(server.asked, ['orders-service/prod']);
    await lifecycle.stop();
  });

  test('[app-t48] without the server the service starts below it, and takes its values when it is back', async () => {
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
    assert.equal(config.get(OrdersConfig).pageSize, 30);
    testMatch.like(connections.find('config-server', 'main'), {
      isUp: false,
      isRequired: false,
      direction: 'outbound',
    });
    server.isDown = false;
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(config.get(OrdersConfig).pageSize, 60);
    testMatch.like(configChanges.audit.at(-1), {
      actor: 'config-server',
      reason: 'the config server is back',
    });
    await lifecycle.stop();
  });

  test('[app-t49] wrong options are developer errors', () => {
    assert.throws(
      () => {
        configServer.use({ client: '', environment: 'prod', service: 'x' });
      },
      testMatch.error({ code: 'leyyo.config.server.invalid-options' }),
    );
  });
});
