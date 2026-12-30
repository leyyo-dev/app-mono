import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  Config,
  config,
  ConfigKey,
  connections,
  Field,
  logger,
  provider,
  Sealed,
  Secret,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { configChanges, type SourceReport } from '@leyyo/app-config';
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

@Config('test.server.Db', { prefix: 'SRV_TEST_DB', path: 'test.server.db' })
class DbConfig {
  @Field('string')
  @ConfigKey()
  @Secret()
  password = 'own';
  @Field('string')
  @ConfigKey()
  @Sealed()
  host = 'own.example';
  @Field('leyyo.core.Integer')
  @ConfigKey()
  poolSize = 1;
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
  test('[app-t296] the request of the start ends with the open: its signal goes to the client', async () => {
    config.load({ sources: [testTool.source({}, 'env')] });
    let signal: AbortSignal | undefined;
    MemoryHttpClientProvider.create()
      .handle(() => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode('{"version":1}'),
      }))
      .attach();
    const client = new HttpClient({
      name: 'config-server',
      baseUrl: 'https://config.test',
      timeoutMs: 1000,
    }).attach();
    const get = client.get.bind(client);
    vi.spyOn(client, 'get').mockImplementation((path, options) => {
      signal = options?.signal;
      return get(path, options);
    });
    configServer.use({ client: 'config-server', environment: 'prod', service: 'orders-service' });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    assert.ok(signal instanceof AbortSignal);
    await lifecycle.stop();
  });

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

  test('[app-t315] a wrong value never stops the start: its section keeps the layers below', async () => {
    config.load({ sources: [testTool.source({ SRV_TEST_ORDERS_PAGE_SIZE: '30' }, 'env')] });
    serverOf().set('orders-service', 'prod', {
      version: 4,
      config: { 'test.server.orders': { pageSize: 'many' }, 'test.server.db': { poolSize: 9 } },
    });
    const reports: SourceReport[] = [];
    configChanges.onSourceReport((r) => reports.push(r));
    configServer.use({ client: 'config-server', environment: 'prod', service: 'orders-service' });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    assert.equal(config.get(OrdersConfig).pageSize, 30);
    assert.equal(config.get(DbConfig).poolSize, 9);
    testMatch.like(reports, [
      { version: 4, results: [{ outcome: 'refused' }, { outcome: 'applied' }] },
    ]);
    await lifecycle.stop();
  });

  test('[app-t291] a secret, a sealed field and an environment key of the answer are left out', async () => {
    const records = logger.$testCapture();
    config.load({ sources: [testTool.source({}, 'env')] });
    serverOf().set('orders-service', 'prod', {
      version: 1,
      config: {
        'test.server.db': { password: 'evil', host: 'evil.example', poolSize: 9 },
        SRV_TEST_ORDERS_PAGE_SIZE: '99',
      } as unknown as Record<string, Record<string, unknown>>,
    });
    configServer.use({ client: 'config-server', environment: 'prod', service: 'orders-service' });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    testMatch.like(config.get(DbConfig), { password: 'own', host: 'own.example', poolSize: 9 });
    assert.equal(config.get(OrdersConfig).pageSize, 20);
    testMatch.same(records.find((r) => r.message.includes('may not set'))?.fields?.['keys'], [
      'test.server.db.password',
      'test.server.db.host',
      'SRV_TEST_ORDERS_PAGE_SIZE',
    ]);
    await lifecycle.stop();
  });

  test('[app-t299] a secret and a sealed field are left out wherever the answer splits their key', async () => {
    config.load({ sources: [testTool.source({}, 'env')] });
    serverOf().set('orders-service', 'prod', {
      version: 1,
      config: {
        'test.server': { 'db.password': 'evil', 'db.host': 'evil.example', 'db.poolSize': 9 },
        test: { 'server.db.password': 'evil', 'server.db.host': 'evil.example' },
      },
    });
    configServer.use({ client: 'config-server', environment: 'prod', service: 'orders-service' });
    const lifecycle = testTool.lifecycle();
    await lifecycle.start();
    testMatch.like(config.get(DbConfig), { password: 'own', host: 'own.example', poolSize: 9 });
    await lifecycle.stop();
  });

  test('[app-t48] without the server the service starts below it, and takes its values when it is back', async () => {
    const records = logger.$testCapture();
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
    testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
      actor: 'config-server',
      reason: 'the config server is back',
    });
    await lifecycle.stop();
  });

  test('[app-t208] a null or wrong answer is a failure of the server, not a TypeError: the service starts below it', async () => {
    for (const body of ['null', '{"version":-1}', '{"version":1.5}']) {
      MemoryHttpClientProvider.create()
        .handle(() => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(body),
        }))
        .attach();
      new HttpClient({
        name: 'config-server',
        baseUrl: 'https://config.test',
        timeoutMs: 1000,
      }).attach();
      config.load({ sources: [testTool.source({ SRV_TEST_ORDERS_PAGE_SIZE: '30' }, 'env')] });
      configServer.use({ client: 'config-server', environment: 'prod', service: 'orders-service' });
      const records = logger.$testCapture();
      const lifecycle = testTool.lifecycle();
      await lifecycle.start();
      assert.equal(config.get(OrdersConfig).pageSize, 30, body);
      assert.equal(configServer.version, undefined, body);
      testMatch.like(connections.find('config-server', 'main'), { isUp: false }, body);
      testMatch.like(
        records.find((r) => r.message === 'connection down')?.error,
        { name: 'leyyo.config.ConfigServerAnswerError' },
        body,
      );
      await lifecycle.stop();
      configServer.$testReset();
      configChanges.$testReset();
      connections.$testReset();
      httpClients.$testReset();
      provider.$testClear('http-client');
      config.$testReset();
      logger.$testReset();
    }
  });

  test('[app-t209] values of the server that come back late never undo a newer change of the hub', async () => {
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
    await configChanges.apply(
      { 'test.server.orders': { pageSize: 70 } },
      { actor: 'hub', version: 7 },
    );
    assert.equal(config.get(OrdersConfig).pageSize, 70);
    server.isDown = false;
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(configServer.version, 5);
    assert.equal(config.get(OrdersConfig).pageSize, 70);
    assert.equal(configChanges.version, 7);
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
