import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  AUTH_CLAIMS,
  callScope,
  config,
  Field,
  knownPii,
  logger,
  Pii,
  provider,
  runInScope,
  Secret,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { defineLocalEvent, localEvents } from '@leyyo/app-events';
import { HttpClient, httpClients, type HttpClientConfig } from '@leyyo/http';
import { MemoryHttpClientProvider } from '@leyyo/http/testing';
import {
  AmplitudeSink,
  analytics,
  AnalyticsHost,
  MixpanelSink,
  PostHogSink,
  SegmentSink,
  type AnalyticsSink,
} from '@leyyo/app-analytics';
import { AnalyticsSinkMemory } from '@leyyo/app-analytics/testing';

const PLACED = defineLocalEvent<Record<string, unknown>>('shop.orders.order-placed');
const PAID = defineLocalEvent<Record<string, unknown>>('shop.orders.order-paid');
const LOGGED_IN = defineLocalEvent<Record<string, unknown>>('shop.users.logged-in');

class Customer {
  @Field('leyyo.core.PlainText')
  plan = 'pro';
  @Field('leyyo.core.PlainText')
  @Pii()
  email = 'ada@example.com';
  @Field('leyyo.core.PlainText')
  @Secret()
  token = 'tok-secret-1';
}

afterEach(() => {
  vi.useRealTimers();
  analytics.$testReset();
  localEvents.$testReset();
  httpClients.$testReset();
  provider.$testClear('http-client');
  knownPii.$testReset();
  config.$testReset();
  logger.$testReset();
});

/** Emits an event in a call of the user (`sub` claim), or of nobody. */
function emitAs<D>(
  user: string | undefined,
  event: { readonly name: string; readonly data?: D },
  data: D,
): Promise<void> {
  return runInScope('test', () => {
    if (user !== undefined) {
      callScope()?.set(AUTH_CLAIMS, { sub: user });
    }
    return localEvents.emit(event, data);
  });
}

describe('analytics', () => {
  test('[app-t255] the events chosen by name or pattern reach the sink with the user of the call', async () => {
    const sink = new AnalyticsSinkMemory();
    analytics.use({ sink, events: [LOGGED_IN, 'shop.orders.*'] });
    await emitAs('u-1', PLACED, { total: 40 });
    await emitAs('u-2', LOGGED_IN, {});
    await emitAs('u-1', defineLocalEvent('shop.stock.changed'), { sku: 'a' });
    assert.equal(analytics.pending, 2);
    await analytics.flush();
    testMatch.like(sink.events, [
      { name: 'shop.orders.order-placed', userId: 'u-1', properties: { total: 40 } },
      { name: 'shop.users.logged-in', userId: 'u-2', properties: {} },
    ]);
    assert.match(sink.events[0]?.id ?? '', /^[0-9a-f-]{36}$/);
    assert.ok(sink.events[0]?.at instanceof Date);
    assert.equal(analytics.pending, 0);
  });

  test('[app-t256] an event without a user is skipped; userOf and propertiesOf replace the defaults', async () => {
    const sink = new AnalyticsSinkMemory();
    const other = new AnalyticsSinkMemory('other');
    analytics.use({ sink, events: [PLACED] });
    analytics.use({
      sink: other,
      events: [PLACED],
      userOf: (data) => (data as { buyer: string }).buyer,
      propertiesOf: (data) => ({ total: (data as { total: number }).total }),
    });
    await emitAs(undefined, PLACED, { buyer: 'b-7', total: 9, note: 'x' });
    await analytics.flush();
    testMatch.same(sink.events, []);
    testMatch.like(other.events, [{ userId: 'b-7', properties: { total: 9 } }]);
    assert.equal(Object.hasOwn(other.events[0]?.properties ?? {}, 'note'), false);
  });

  test('[app-t257] personal data and secrets are left out at any depth; dates become texts', async () => {
    const sink = new AnalyticsSinkMemory();
    analytics.use({ sink, events: [PAID], omit: ['Phone'] });
    const at = new Date('2026-12-18T10:00:00.000Z');
    await runInScope('test', () => {
      callScope()?.set(AUTH_CLAIMS, { sub: 'u-1' });
      knownPii.add('Ada Lovelace');
      return localEvents.emit(PAID, {
        customer: new Customer(),
        customers: [new Customer()],
        buyer: 'Ada Lovelace',
        phone: '+90 555 000 00 00',
        nested: { phone: '1', at, amount: 12, run: () => undefined },
      });
    });
    await analytics.flush();
    testMatch.same(sink.events[0]?.properties, {
      customer: { plan: 'pro' },
      customers: [{ plan: 'pro' }],
      nested: { at: '2026-12-18T10:00:00.000Z', amount: 12 },
    });
    assert.doesNotMatch(JSON.stringify(sink.events), /ada@example|tok-secret|Ada Lovelace|555/);
  });

  test('[app-t258] full batches go at once; a sink that is down keeps its events up to ANALYTICS_MAX_QUEUE', async () => {
    config.load({
      sources: [testTool.source({ ANALYTICS_BATCH_SIZE: '2', ANALYTICS_MAX_QUEUE: '3' }, 'env')],
    });
    const records = logger.$testCapture();
    const sink = new AnalyticsSinkMemory();
    analytics.use({ sink, events: [PLACED] });
    await emitAs('u-1', PLACED, { n: 1 });
    assert.equal(sink.batches.length, 0);
    await emitAs('u-1', PLACED, { n: 2 });
    await testTool.flush();
    testMatch.like(sink.batches, [[{ properties: { n: 1 } }, { properties: { n: 2 } }]]);

    sink.isDown = true;
    for (const n of [3, 4, 5, 6]) {
      await emitAs('u-1', PLACED, { n });
    }
    await analytics.flush();
    assert.equal(analytics.pending, 3);
    assert.ok(records.some((r) => r.message === 'analytics events not sent'));
    assert.ok(records.some((r) => r.message === 'analytics events dropped'));
    sink.isDown = false;
    await analytics.flush();
    testMatch.same(
      sink.events.map((e) => e.properties['n']),
      [1, 2, 4, 5, 6],
    );
  });

  test('[app-t259] AnalyticsHost sends every ANALYTICS_FLUSH_MS and what is left at shutdown', async () => {
    vi.useFakeTimers();
    config.load({ sources: [testTool.source({ ANALYTICS_FLUSH_MS: '1000' }, 'env')] });
    const sink = new AnalyticsSinkMemory();
    analytics.use({ sink, events: [PLACED] });
    const lifecycle = testTool.lifecycle([AnalyticsHost]);
    await lifecycle.start();
    await emitAs('u-1', PLACED, { n: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(sink.events.length, 1);
    await emitAs('u-1', PLACED, { n: 2 });
    await lifecycle.stop();
    assert.equal(sink.events.length, 2);
  });

  test('[app-t260] a sink needs a name and events, and a name is used once', () => {
    assert.equal(
      testTool.codeOf(() => {
        analytics.use({ sink: new AnalyticsSinkMemory(), events: [] });
      }),
      'leyyo.analytics.invalid-options',
    );
    assert.equal(
      testTool.codeOf(() => {
        analytics.use({ sink: new AnalyticsSinkMemory(' '), events: [PLACED] });
      }),
      'leyyo.analytics.invalid-options',
    );
    analytics.use({ sink: new AnalyticsSinkMemory(), events: [PLACED] });
    assert.equal(
      testTool.codeOf(() => {
        analytics.use({ sink: new AnalyticsSinkMemory(), events: [PAID] });
      }),
      'leyyo.analytics.duplicate-sink',
    );
  });
});

/** A request the fake service took. */
interface Taken {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

/** An HTTP client `name` whose requests a fake service answers 200 and keeps. */
function serviceOf(options: HttpClientConfig): Taken[] {
  const taken: Taken[] = [];
  MemoryHttpClientProvider.create()
    .handle((request) => {
      const body = request.body instanceof Uint8Array ? new TextDecoder().decode(request.body) : '';
      taken.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: body === '' ? undefined : (JSON.parse(body) as unknown),
      });
      return { status: 200, headers: {}, body: new Uint8Array() };
    })
    .attach();
  new HttpClient({ timeoutMs: 1000, ...options }).attach();
  return taken;
}

/** Sends one event of `u-1` through the sink, as the hosted services would take it. */
async function sendOne(sink: AnalyticsSink): Promise<void> {
  analytics.use({ sink, events: [PLACED] });
  await emitAs('u-1', PLACED, { total: 40 });
  await analytics.flush();
  assert.equal(analytics.pending, 0);
}

describe('hosted sinks (acc: fake transports; no account yet)', () => {
  test('[app-t261] PostHog takes a batch with the api key, distinct_id and uuid', async () => {
    const taken = serviceOf({ name: 'posthog', baseUrl: 'https://eu.i.posthog.test' });
    await sendOne(new PostHogSink({ client: 'posthog', apiKey: 'phc_test' }));
    testMatch.like(taken, [
      {
        method: 'POST',
        url: 'https://eu.i.posthog.test/batch/',
        body: {
          api_key: 'phc_test',
          batch: [
            { event: 'shop.orders.order-placed', distinct_id: 'u-1', properties: { total: 40 } },
          ],
        },
      },
    ]);
  });

  test('[app-t262] Segment takes track calls with userId and messageId, the write key as Basic', async () => {
    const taken = serviceOf({
      name: 'segment',
      baseUrl: 'https://api.segment.test',
      basicAuth: { user: 'write-key', password: '' },
    });
    await sendOne(new SegmentSink({ client: 'segment' }));
    testMatch.like(taken, [
      {
        url: 'https://api.segment.test/v1/batch',
        body: {
          batch: [{ type: 'track', event: 'shop.orders.order-placed', userId: 'u-1' }],
        },
      },
    ]);
    const auth = Object.entries(taken[0]?.headers ?? {}).find(
      ([k]) => k.toLowerCase() === 'authorization',
    )?.[1];
    assert.equal(auth, `Basic ${Buffer.from('write-key:').toString('base64')}`);
  });

  test('[app-t263] Mixpanel imports events with distinct_id, $insert_id and the time in ms', async () => {
    const taken = serviceOf({ name: 'mixpanel', baseUrl: 'https://api-eu.mixpanel.test' });
    await sendOne(new MixpanelSink({ client: 'mixpanel', projectId: '42' }));
    testMatch.like(taken, [
      {
        url: 'https://api-eu.mixpanel.test/import?strict=1&project_id=42',
        body: [
          { event: 'shop.orders.order-placed', properties: { distinct_id: 'u-1', total: 40 } },
        ],
      },
    ]);
    const properties = (taken[0]?.body as { properties: Record<string, unknown> }[])[0]?.properties;
    assert.equal(typeof properties?.['time'], 'number');
    assert.equal(typeof properties?.['$insert_id'], 'string');
  });

  test('[app-t264] Amplitude takes a batch upload with user_id and insert_id', async () => {
    const taken = serviceOf({ name: 'amplitude', baseUrl: 'https://api2.amplitude.test' });
    await sendOne(new AmplitudeSink({ client: 'amplitude', apiKey: 'amp-key' }));
    testMatch.like(taken, [
      {
        url: 'https://api2.amplitude.test/batch',
        body: {
          api_key: 'amp-key',
          events: [
            {
              event_type: 'shop.orders.order-placed',
              user_id: 'u-1',
              event_properties: { total: 40 },
            },
          ],
        },
      },
    ]);
  });

  test('[app-t289] a plain object is sent without the names that hold personal or secret data', async () => {
    const sink = new AnalyticsSinkMemory();
    analytics.use({ sink, events: [PLACED], keep: ['card'], omit: ['nick_name'] });
    await emitAs('u-1', PLACED, {
      total: 5,
      name: 'Lamp',
      email: 'ada@example.com',
      card: 'ace',
      nickName: 'a',
      payment: { password: 'hunter2', 'Credit-Card': '4111111111111111', method: 'transfer' },
    });
    await analytics.flush();
    testMatch.same(sink.events[0]?.properties, {
      total: 5,
      name: 'Lamp',
      card: 'ace',
      payment: { method: 'transfer' },
    });
  });

  test('[app-t290] an event whose sub is an e-mail address is not sent, unless userOf gives it', async () => {
    const records = logger.$testCapture();
    const sink = new AnalyticsSinkMemory();
    analytics.use({ sink, events: [PLACED] });
    await emitAs('grace@example.com', PLACED, { total: 5 });
    await emitAs('grace@example.com', PLACED, { total: 6 });
    assert.equal(analytics.pending, 0);
    const warned = records.filter((r) => r.message.includes('user is personal data'));
    assert.equal(warned.length, 1);
    assert.ok(!JSON.stringify(warned).includes('grace'));
    analytics.$testReset();
    analytics.use({ sink, events: [PLACED], userOf: () => 'grace@example.com' });
    await emitAs(undefined, PLACED, { total: 7 });
    assert.equal(analytics.pending, 1);
  });
});
