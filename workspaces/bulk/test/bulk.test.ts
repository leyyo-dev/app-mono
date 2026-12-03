import { afterAll, afterEach, beforeAll, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  CALL_REQUEST,
  Container,
  developerWarnings,
  getFqn,
  lifecycleExtensions,
  logger,
  type DeveloperError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  config,
  ConflictError,
  Field,
  Fqn,
  Input,
  NoInput,
  Output,
  packageGuard,
  provider,
  type HandlerContext,
} from '@leyyo/core';
import { EventStream, Get, Header, Path, Post } from '@leyyo/common-http';
import {
  Controller,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  httpServer,
  MemoryHttpProvider,
} from '@leyyo/server';
import type { BulkResponseBody } from '@leyyo/app-types';
import { BulkController } from '@leyyo/app-bulk';

class OrderIdDto {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
}

class OrderDto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  title!: string;
}

class NewOrderDto {
  @Field('leyyo.core.PlainText')
  title!: string;
  @Header('Accept-Language')
  @Field('leyyo.core.PlainText | undefined')
  language?: string;
}

let running = 0;
let mostRunning = 0;

@Controller({ path: '/orders' })
class OrderController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output(OrderDto)
  async one(input: OrderIdDto, ctx?: HandlerContext): Promise<OrderDto> {
    running += 1;
    mostRunning = Math.max(mostRunning, running);
    await testTool.settle(5);
    running -= 1;
    if (input.orderId === 13) {
      throw new ConflictError('Order is locked', { orderId: 13 });
    }
    const limit = ctx?.find(HTTP_REQUEST)?.query['limit'];
    return Object.assign(new OrderDto(), { id: input.orderId, title: `limit ${String(limit)}` });
  }

  @Post()
  @Input(NewOrderDto)
  @Output(OrderDto)
  create(input: NewOrderDto): Promise<OrderDto> {
    return Promise.resolve(
      Object.assign(new OrderDto(), { id: 9, title: `${input.title} ${input.language ?? '-'}` }),
    );
  }
}

/** Answers the headers an entry arrived with. */
@Controller({ path: '/echo' })
class EchoController {
  @Get()
  @NoInput()
  @Output('Record<string, string | undefined>')
  echo(_input: undefined, ctx?: HandlerContext): Record<string, string | undefined> {
    const headers = ctx?.find(HTTP_REQUEST)?.headers ?? {};
    return {
      forwardedFor: headers['x-forwarded-for'],
      forwarded: headers['forwarded'],
      realIp: headers['x-real-ip'],
      caller: headers['caller'],
      language: headers['accept-language'],
    };
  }
}

/** Sets a cookie and answers the cookies an entry arrived with. */
@Controller({ path: '/session' })
class SessionController {
  @Get()
  @NoInput()
  @Output('Record<string, string | undefined>')
  session(_input: undefined, ctx?: HandlerContext): Record<string, string | undefined> {
    ctx?.find(HTTP_RESPONSE)?.setCookie('sid', 'secret-session', { httpOnly: true });
    ctx?.find(HTTP_RESPONSE)?.setHeader('ETag', '"v1"');
    return { cookie: ctx?.find(HTTP_REQUEST)?.headers['cookie'] };
  }
}

/** Answers after a while, or a large text. */
@Controller({ path: '/slow' })
class SlowController {
  @Get()
  @NoInput()
  @Output('Record<string, string>')
  async slow(): Promise<{ text: string }> {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { text: 'late' };
  }

  @Get('/big')
  @NoInput()
  @Output('Record<string, string>')
  big(): { text: string } {
    return { text: 'x'.repeat(600) };
  }
}

/** A feed that never ends, as an export or an event stream that a bulk entry may name. */
@Controller({ path: '/feed' })
class FeedController {
  @Get()
  @EventStream()
  @Output(OrderDto)
  async *endless(): AsyncIterable<OrderDto> {
    for (let id = 1; ; id++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      yield Object.assign(new OrderDto(), { id, title: 'x'.repeat(100) });
    }
  }
}

/** Answers the address of the socket its call came from (`CALL_REQUEST.peer`). */
@Controller({ path: '/peer' })
class PeerController {
  @Get()
  @NoInput()
  @Output('Record<string, string | undefined>')
  peer(_input: undefined, ctx?: HandlerContext): Record<string, string | undefined> {
    const request = ctx?.find(CALL_REQUEST);
    return { peer: request?.peer, ip: request?.ip };
  }
}

let internalCalls = 0;

/** A Leyyo controller whose base path comes from a function, like the probes of app-infra. */
@Fqn('leyyo.bulk.test.ProbeController')
@Controller({ path: () => 'probes' })
class ProbeController {
  @Get('/info')
  @Output('Record<string, string>')
  info(): { pod: string } {
    internalCalls += 1;
    return { pod: '10.0.0.7' };
  }
}

/** A Leyyo controller under the reserved prefix, like the docs. */
@Fqn('leyyo.bulk.test.DocsController')
@Controller({ path: '/leyyo/docs' })
class DocsController {
  @Get()
  @Output('Record<string, string>')
  docs(): { title: string } {
    internalCalls += 1;
    return { title: 'docs' };
  }
}

let memory: MemoryHttpProvider;

function load(values: Record<string, unknown> = {}): void {
  config.load({ sources: [testTool.source(values)] });
}

const bulk = (body: unknown, headers: Record<string, string> = {}) =>
  memory.inject({ method: 'POST', path: '/orders-api/bulk', body, headers });

beforeAll(() => {
  memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
  httpServer.mount({
    controllers: [
      OrderController,
      EchoController,
      SessionController,
      SlowController,
      BulkController,
      ProbeController,
      DocsController,
      FeedController,
      PeerController,
    ],
  });
});

afterEach(() => {
  config.$testReset();
});

afterAll(() => {
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('bulk requests', () => {
  test('[app-t153] the bulk route is a route of Leyyo: no unsecured-route check closes it, its entries keep their own security', () => {
    assert.equal(getFqn(BulkController), 'leyyo.bulk.BulkController');
  });

  test('[app-t37] runs the entries through the routes; results come by the same keys', async () => {
    load();
    const reply = await bulk(
      {
        one: { method: 'GET', path: '/orders/7', query: { limit: [5] } },
        created: {
          method: 'POST',
          path: '/orders',
          headers: { 'Accept-Language': 'tr' },
          body: { title: 'new' },
        },
      },
      { 'correlation-id': 'bulk-1', 'accept-language': 'en', 'content-type': 'application/json' },
    );
    assert.equal(reply.status, 200);
    const results = reply.body as BulkResponseBody;
    testMatch.same(Object.keys(results), ['one', 'created']);
    testMatch.like(results['one'], {
      status: 200,
      statusMessage: 'OK',
      body: { id: 7, title: 'limit 5' },
    });
    assert.equal(results['one']?.headers['Correlation-Id'], 'bulk-1');
    testMatch.like(results['created'], {
      status: 201,
      statusMessage: 'Created',
      body: { id: 9, title: 'new tr' },
    });
  });

  test('[app-t38] an entry fails alone: handler errors, unknown routes, a nested bulk', async () => {
    load();
    const results = (
      await bulk({
        locked: { method: 'GET', path: '/orders/13' },
        missing: { method: 'GET', path: '/nothing' },
        nested: { method: 'POST', path: '/Bulk/', body: {} },
        ok: { method: 'GET', path: '/orders/1' },
      })
    ).body as BulkResponseBody;
    testMatch.like(results['locked'], {
      status: 409,
      body: { name: 'leyyo.core.ConflictError' },
    });
    testMatch.like(results['missing'], {
      status: 404,
      body: { name: 'leyyo.http.RouteNotFoundError' },
    });
    testMatch.like(results['nested'], {
      status: 400,
      body: { name: 'leyyo.bulk.NestedBulkError' },
    });
    assert.equal(results['ok']?.status, 200);
  });

  test('[app-t39] a body that is not entries by key is 400, too many entries 413', async () => {
    load({ BULK_MAX_ENTRIES: '2' });
    const invalid = await bulk([{ method: 'GET', path: '/orders/1' }]);
    assert.equal(invalid.status, 400);
    testMatch.like(invalid.body, { name: 'leyyo.bulk.BulkBodyInvalidError' });
    const wrongMethod = await bulk({ a: { method: 'HEAD', path: '/orders/1' } });
    testMatch.like(wrongMethod.body, {
      name: 'leyyo.bulk.BulkBodyInvalidError',
      params: { key: 'a', field: 'method' },
    });
    const wrongPath = await bulk({ a: { method: 'GET', path: '/orders/1?limit=5' } });
    testMatch.like(wrongPath.body, { params: { key: 'a', field: 'path' } });
    const many = await bulk({
      a: { method: 'GET', path: '/orders/1' },
      b: { method: 'GET', path: '/orders/2' },
      c: { method: 'GET', path: '/orders/3' },
    });
    assert.equal(many.status, 413);
    testMatch.like(many.body, { name: 'leyyo.bulk.BulkTooLargeError' });
  });

  test('[app-t40] at most BULK_CONCURRENCY entries run at the same time', async () => {
    load({ BULK_CONCURRENCY: '2' });
    mostRunning = 0;
    const entries = Object.fromEntries(
      [1, 2, 3, 4, 5].map((id) => [
        `o${String(id)}`,
        { method: 'GET', path: `/orders/${String(id)}` },
      ]),
    );
    const results = (await bulk(entries)).body as BulkResponseBody;
    assert.equal(
      Object.values(results).every((r) => r.status === 200),
      true,
    );
    assert.equal(mostRunning, 2);
  });

  test('[app-t41] Leyyo endpoints are 404 for an entry and never run, in any spelling', async () => {
    load();
    assert.equal(
      (await memory.inject({ method: 'GET', path: '/orders-api/probes/info' })).status,
      200,
    );
    internalCalls = 0;
    const results = (
      await bulk({
        info: { method: 'GET', path: '/probes/info' },
        upper: { method: 'GET', path: '/Probes/info/' },
        doubled: { method: 'GET', path: '//probes//info' },
        docs: { method: 'GET', path: '/leyyo/docs' },
        reserved: { method: 'GET', path: '/LEYYO/anything' },
        ok: { method: 'GET', path: '/orders/1' },
      })
    ).body as BulkResponseBody;
    for (const key of ['info', 'upper', 'doubled', 'docs', 'reserved']) {
      testMatch.like(results[key], {
        status: 404,
        body: { name: 'leyyo.http.RouteNotFoundError' },
      });
    }
    assert.equal(results['ok']?.status, 200);
    assert.equal(internalCalls, 0);
  });

  test('[app-t42] an entry never sets where the call comes from or who the caller is: it is refused alone', async () => {
    load();
    const spoofs = {
      'X-Forwarded-For': '6.6.6.6',
      Forwarded: 'for=6.6.6.6',
      'X-Real-Ip': '6.6.6.6',
      Caller: '{"kind":"admin"}',
      Authorization: 'Bearer other',
      Cookie: 'sid=other',
      Host: 'evil.example',
    };
    const results = (
      await bulk(
        {
          ...Object.fromEntries(
            Object.entries(spoofs).map(([name, value]) => [
              name,
              { method: 'GET', path: '/echo', headers: { [name]: value } },
            ]),
          ),
          fine: { method: 'GET', path: '/echo', headers: { 'Accept-Language': 'tr' } },
        },
        { 'x-forwarded-for': '203.0.113.9', 'accept-language': 'en' },
      )
    ).body as BulkResponseBody;
    for (const name of Object.keys(spoofs)) {
      testMatch.like(results[name], {
        status: 400,
        body: {
          name: 'leyyo.bulk.BulkHeaderNotAllowedError',
          params: { header: name.toLowerCase() },
        },
      });
    }
    // The bulk request's values reach the entry; its own allowed header is over them.
    testMatch.like(results['fine']?.body, { forwardedFor: '203.0.113.9', language: 'tr' });
  });

  test('[app-t43] BULK_ENTRY_HEADERS lists what an entry may set; a header no entry may set stops the start', () => {
    load({ BULK_ENTRY_HEADERS: ['accept', 'authorization'] });
    const extension = lifecycleExtensions.list().find((e) => e.name === 'leyyo.bulk.BulkConfig');
    assert.equal(
      testTool.codeOf(() => extension?.attach(new Container())),
      'leyyo.bulk.header-not-allowable',
    );
    config.$testReset();
    load({ BULK_ENTRY_HEADERS: ['x-gateway-user'], BULK_ENTRY_DENIED_HEADERS: ['X-Gateway-User'] });
    assert.equal(
      testTool.codeOf(() => extension?.attach(new Container())),
      'leyyo.bulk.header-not-allowable',
    );
  });

  test('[app-t159] a bulk request with a single entry is answered and warned of once', async () => {
    load();
    const lines = logger.$testCapture();
    onTestFinished(() => {
      developerWarnings.$testReset();
      logger.$testReset();
    });
    const one = { only: { method: 'GET', path: '/echo' } };
    const first = await bulk(one);
    testMatch.like(first.body, { only: { status: 200 } });
    await bulk(one);
    await bulk({ a: { method: 'GET', path: '/echo' }, b: { method: 'GET', path: '/echo' } });
    const warned = lines.filter(
      (l) => (l.error as { code?: string } | undefined)?.code === 'leyyo.bulk.single.entry',
    );
    assert.equal(warned.length, 1);
  });

  test('[app-t160] without a correlation id of the bulk request, every entry carries the one of the bulk call', async () => {
    load();
    const reply = await bulk({
      a: { method: 'GET', path: '/echo' },
      b: { method: 'GET', path: '/echo' },
    });
    const results = reply.body as BulkResponseBody;
    const ids = Object.values(results).map((r) => r.headers['Correlation-Id']);
    assert.equal(typeof ids[0], 'string');
    assert.equal(ids[0], ids[1]);
    assert.equal(ids[0], reply.headers['Correlation-Id']);
  });

  test('[app-t183] a valid body is answered 200 also when every entry fails', async () => {
    load();
    const reply = await bulk({
      locked: { method: 'GET', path: '/orders/13' },
      missing: { method: 'GET', path: '/nothing' },
    });
    assert.equal(reply.status, 200);
    const results = reply.body as BulkResponseBody;
    testMatch.same(
      Object.values(results).map((r) => r.status),
      [409, 404],
    );
  });

  test('[app-t184] an entry never sets its correlation id: it is refused alone, the others carry the bulk call one', async () => {
    load();
    const results = (
      await bulk(
        {
          own: { method: 'GET', path: '/echo', headers: { 'Correlation-Id': 'entry-own' } },
          alias: { method: 'GET', path: '/echo', headers: { 'X-Correlation-Id': 'entry-own' } },
          fine: { method: 'GET', path: '/echo' },
        },
        { 'correlation-id': 'bulk-7' },
      )
    ).body as BulkResponseBody;
    for (const key of ['own', 'alias']) {
      testMatch.like(results[key], {
        status: 400,
        body: { name: 'leyyo.bulk.BulkHeaderNotAllowedError' },
      });
    }
    assert.equal(results['fine']?.headers['Correlation-Id'], 'bulk-7');
    assert.ok(!JSON.stringify(results).includes('entry-own'));
  });

  test('[app-t154] an entry may set only the listed headers; another one is refused alone', async () => {
    load({ BULK_ENTRY_HEADERS: ['accept'] });
    const results = (
      await bulk({
        listed: { method: 'GET', path: '/echo', headers: { Accept: 'application/json' } },
        other: { method: 'GET', path: '/echo', headers: { 'Accept-Language': 'tr' } },
      })
    ).body as BulkResponseBody;
    testMatch.like(results['listed'], { status: 200 });
    testMatch.like(results['other'], {
      status: 400,
      body: { params: { header: 'accept-language' } },
    });
  });

  test('[app-t155] entries get the cookies BULK_INHERITED_COOKIES names; a Set-Cookie of an entry never reaches the results', async () => {
    load({ BULK_INHERITED_COOKIES: ['sid'] });
    const results = (
      await bulk({ one: { method: 'GET', path: '/session' } }, { cookie: 'sid=abc; tracker=xyz' })
    ).body as BulkResponseBody;
    testMatch.like(results['one'], { status: 200, body: { cookie: 'sid=abc' } });
    assert.ok(!JSON.stringify(results).includes('secret-session'));
    assert.equal(results['one']?.headers['ETag'] ?? results['one']?.headers['etag'], '"v1"');
  });

  test('[app-t156] an entry with too many or too large headers is answered 431 alone', async () => {
    load({ BULK_ENTRY_MAX_HEADERS: 1, BULK_ENTRY_MAX_HEADER_BYTES: 64 });
    const results = (
      await bulk({
        many: { method: 'GET', path: '/echo', headers: { Accept: 'a', Prefer: 'b' } },
        big: { method: 'GET', path: '/echo', headers: { Accept: 'x'.repeat(100) } },
        ok: { method: 'GET', path: '/echo', headers: { Accept: 'a' } },
      })
    ).body as BulkResponseBody;
    testMatch.like(results['many'], {
      status: 431,
      body: { name: 'leyyo.bulk.BulkHeadersTooLargeError' },
    });
    testMatch.like(results['big'], { status: 431 });
    testMatch.like(results['ok'], { status: 200 });
  });

  test('[app-t157] past BULK_TIMEOUT_MS an entry is answered 504; one not started is not run', async () => {
    load({ BULK_TIMEOUT_MS: 50, BULK_CONCURRENCY: 1 });
    const results = (
      await bulk({
        slow: { method: 'GET', path: '/slow' },
        after: { method: 'GET', path: '/echo' },
      })
    ).body as BulkResponseBody;
    // A 5xx answer hides its error behind leyyo.core.InternalError, as every one does; the status says it.
    testMatch.like(results['slow'], { status: 504, statusMessage: 'Gateway Timeout' });
    testMatch.like(results['after'], { status: 504 });
  });

  test('[app-t158] results past BULK_MAX_RESPONSE_BYTES are answered 507 without their bodies', async () => {
    load({ BULK_MAX_RESPONSE_BYTES: 1000, BULK_CONCURRENCY: 1 });
    const results = (
      await bulk({
        first: { method: 'GET', path: '/slow/big' },
        second: { method: 'GET', path: '/slow/big' },
        third: { method: 'GET', path: '/echo' },
      })
    ).body as BulkResponseBody;
    testMatch.like(results['first'], { status: 200 });
    testMatch.like(results['second'], { status: 507, statusMessage: 'Insufficient Storage' });
    assert.ok(!JSON.stringify(results['second']).includes('xxxx'));
    testMatch.like(results['third'], { status: 507 });
  });
});

describe('bulk entries that stream, and where they come from', () => {
  test('[app-t178] a streamed answer is refused at BULK_MAX_RESPONSE_BYTES while it is read, never read whole', async () => {
    load({ BULK_MAX_RESPONSE_BYTES: 1000, BULK_CONCURRENCY: 1, BULK_TIMEOUT_MS: 5000 });
    const startedAt = performance.now();
    // The abuse case: an entry names a route whose answer never ends (an export, a feed).
    const results = (
      await bulk({
        first: { method: 'GET', path: '/orders/1' },
        feed: { method: 'GET', path: '/feed' },
        after: { method: 'GET', path: '/orders/2' },
      })
    ).body as BulkResponseBody;
    testMatch.like(results['first'], { status: 200 });
    testMatch.like(results['feed'], { status: 507, statusMessage: 'Insufficient Storage' });
    assert.ok(!JSON.stringify(results['feed']).includes('xxxx'));
    testMatch.like(results['after'], { status: 507 });
    // Stopped at the bytes, long before the time of the bulk request.
    assert.ok(performance.now() - startedAt < 2000);
  });

  test('[app-t179] every entry comes from the socket of its bulk request (peer), which no header changes', async () => {
    load();
    const results = (
      await memory.inject({
        method: 'POST',
        path: '/orders-api/bulk',
        ip: '203.0.113.7',
        body: {
          a: { method: 'GET', path: '/peer' },
          // The abuse case: an entry claims another address by a header.
          b: { method: 'GET', path: '/peer', headers: { 'x-forwarded-for': '198.51.100.1' } },
        },
      })
    ).body as BulkResponseBody;
    testMatch.like(results['a'], { status: 200, body: { peer: '203.0.113.7' } });
    assert.notEqual((results['b']?.body as { peer?: string } | undefined)?.peer, '198.51.100.1');
  });
});

describe('one copy per process', () => {
  test('[app-t44] the key is set on globalThis under the shared symbol', () => {
    assert.equal(
      (globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/app-bulk/registry')],
      true,
    );
    assert.equal(packageGuard.has('@leyyo/app-bulk'), true);
  });

  test('[app-t45] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    const error = await testTool.rejectionOf(import('@leyyo/app-bulk'));
    assert.equal((error as DeveloperError).code, 'leyyo.core.package.duplicate');
    assert.equal((error as DeveloperError).params['packageName'], '@leyyo/app-bulk');
  });
});
