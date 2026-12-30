import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  backgroundWork,
  BaseError,
  config,
  ErrorDef,
  hub,
  hubSigning,
  logger,
  MultipleError,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { errorHub, hubAreas, type ErrorRaised } from '@leyyo/app-hub';

hubAreas.errors();

afterEach(async () => {
  vi.restoreAllMocks();
  await hub.stop();
  await testResets.$testRun();
});

@ErrorDef({ fqn: 'velo.invoice.InvoiceLockedError' })
class InvoiceLockedError extends BaseError {}

@ErrorDef({ fqn: 'velo.product.ProductMissingError' })
class ProductMissingError extends BaseError {}

describe('watched errors', () => {
  test('[app-t83] the errors named on go up when they are created, off stops them, the start takes the whole list', async () => {
    config.load({ sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true' })] });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['velo.invoice.*'], off: [] }));
    hub.use(central.transport());
    await hub.start();
    assert.ok(central.asked.some((a) => a.channel === 'errors.watched'));
    testMatch.same(errorHub.watched, ['velo.invoice.*']);
    const raised = (): string[] =>
      central.sent
        .filter((s) => s.channel === 'errors.raised')
        .map((s) => (s.data as { name: string }).name);
    const _first = new InvoiceLockedError({ invoiceId: 7 });
    const _other = new ProductMissingError();
    testMatch.same(raised(), ['velo.invoice.InvoiceLockedError']);
    testMatch.like(central.sent.find((s) => s.channel === 'errors.raised')?.data, {
      message: '',
      params: { invoiceId: 7 },
    });
    await central.publish('errors.watch-changed', {
      on: ['velo.product.ProductMissingError', 'not valid!'],
      off: ['velo.invoice.*'],
    });
    testMatch.same(errorHub.watched, ['velo.product.ProductMissingError']);
    const _again = new InvoiceLockedError();
    const _wrapped = ProductMissingError.from(new Error('gone'));
    testMatch.same(raised(), [
      'velo.invoice.InvoiceLockedError',
      'velo.product.ProductMissingError',
    ]);
    await central.publish('errors.watch-changed', { service: 'another-service', on: ['*'] });
    await central.publish('errors.watch-changed', { off: ['velo.product.ProductMissingError'] });
    testMatch.same(errorHub.watched, []);
    assert.equal([_first, _other, _again, _wrapped].length, 4);
  });

  test('[app-t84] an error made from one told of already is not told again, however deep', async () => {
    config.load({ sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true' })] });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['velo.*'], off: [] }));
    hub.use(central.transport());
    await hub.start();
    const first = new InvoiceLockedError({ invoiceId: 7 });
    const again = ProductMissingError.from(first);
    const deeper = InvoiceLockedError.from(BaseError.from(again));
    const cast = ProductMissingError.cast(first);
    const fresh = ProductMissingError.from(new Error('gone'));
    const raised = central.sent
      .filter((s) => s.channel === 'errors.raised')
      .map((s) => (s.data as { name: string }).name);
    testMatch.same(raised, ['velo.invoice.InvoiceLockedError', 'velo.product.ProductMissingError']);
    assert.equal([again, deeper, cast, fresh].length, 4);
  });

  test('[app-t85] an error goes up as it leaves the service, with the items of a multiple error', async () => {
    config.load({ sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true' })] });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['*'], off: [] }));
    hub.use(central.transport());
    await hub.start();
    const multiple = MultipleError.of([
      new InvoiceLockedError({ invoiceId: 1 }),
      new ProductMissingError({ sku: 'a' }),
    ]);
    const sent = central.sent
      .filter((s) => s.channel === 'errors.raised')
      .map((s) => s.data as ErrorRaised);
    const told = sent.find((r) => r.items !== undefined);
    testMatch.same(
      told?.items?.map((i) => [i.name, i.params]),
      [
        ['velo.invoice.InvoiceLockedError', { invoiceId: 1 }],
        ['velo.product.ProductMissingError', { sku: 'a' }],
      ],
    );
    testMatch.like(told, {
      pod: testMatch.anyOf(String),
      at: testMatch.anyOf(String),
    });
    assert.notEqual(multiple.name, undefined);
  });

  test('[app-t86] errors the transport creates while telling one are not watched: no loop', async () => {
    config.load({ sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true' })] });
    const central = testTool.transport();
    central.answer = { on: ['velo.*'], off: [] };
    hub.use(central);
    await hub.start();
    let sends = 0;
    const made: BaseError[] = [];
    const send = central.send.bind(central);
    central.send = (channel: string, data: object): Promise<void> => {
      if (channel !== 'errors.raised') {
        return send(channel, data);
      }
      sends += 1;
      // The library of the transport fails at once and later, with errors of the same kind.
      made.push(new InvoiceLockedError({ during: 'send' }));
      return new Promise<void>((_resolve, reject) => {
        setTimeout(() => {
          reject(new ProductMissingError({ during: 'flush' }));
        }, 1);
      });
    };
    const error = new InvoiceLockedError({ invoiceId: 7 });
    await testTool.settle(20);
    assert.equal(sends, 1);
    testMatch.like(error.params, { invoiceId: 7 });
    // Outside a send the watcher hears again.
    made.push(new ProductMissingError());
    await testTool.settle(20);
    assert.equal(sends, 2);
    assert.equal(made.length, 3);
  });

  test('[app-t87] off by default: the watch channel is not listened to and nothing is asked', async () => {
    config.load({ sources: [testTool.source()] });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['*'], off: [] }));
    hub.use(central.transport());
    await hub.start();
    assert.equal(central.consumed.has('errors.watch-changed'), false);
    assert.ok(!central.asked.some((a) => a.channel === 'errors.watched'));
    testMatch.same(errorHub.watched, []);
  });

  test('[app-t88] a change of the watched errors is audited before it applies', async () => {
    config.load({ sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true' })] });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: [], off: [] }));
    hub.use(central.transport());
    await hub.start();
    const lines = logger.$testCapture();
    await central.publish('errors.watch-changed', { version: 4, on: ['*'] });
    const audited = lines.find((l) => l.message === 'error watch change from the hub');
    testMatch.like(audited, { logger: 'leyyo.audit.hub', level: 'warn', tags: ['audit'] });
    testMatch.like(audited?.fields, { version: 4, on: ['*'], isWhole: false });
  });

  test('[app-t89] the watched names have a limit; the names past it are skipped with a warning', async () => {
    config.load({
      sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true', HUB_ERRORS_MAX_WATCHED: '2' })],
    });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: [], off: [] }));
    hub.use(central.transport());
    await hub.start();
    const lines = logger.$testCapture();
    await central.publish('errors.watch-changed', { on: ['com.a.*', 'com.b.*', 'com.c.*'] });
    await central.publish('errors.watch-changed', { on: ['com.d.*', 'com.a.*'] });
    testMatch.same(errorHub.watched, ['com.a.*', 'com.b.*']);
    const skipped = lines.filter(
      (l) => l.message === 'the errors to watch are at their limit; names are skipped',
    );
    testMatch.like(
      skipped.map((l) => l.fields),
      [
        { maxWatched: 2, skipped: 1 },
        { maxWatched: 2, skipped: 1 },
      ],
    );
    // Room again after an off.
    await central.publish('errors.watch-changed', { off: ['com.b.*'], on: ['com.d.*'] });
    testMatch.same(errorHub.watched, ['com.a.*', 'com.d.*']);
  });

  test('[app-t90] with HUB_REPORT_KEY a watched error goes up signed, and the central side opens it', async () => {
    config.load({
      sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true', HUB_REPORT_KEY: 'r'.repeat(32) })],
    });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['velo.invoice.*'], off: [] }));
    hub.use(central.transport());
    await hub.start();
    const _error = new InvoiceLockedError({ invoiceId: 8 });
    // Signing is async (WebCrypto), so the report goes up once it is signed.
    await testTool.until(() => central.sent.some((s) => s.channel === 'errors.raised'));
    const sent = central.sent.find((s) => s.channel === 'errors.raised')?.data as
      object | undefined;
    assert.ok(sent !== undefined && '$signature' in sent);
    const opened = await hubSigning.openReport('errors.raised', sent);
    assert.equal(opened.ok, true);
    testMatch.like(opened.data, {
      name: 'velo.invoice.InvoiceLockedError',
      params: { invoiceId: 8 },
    });
    assert.ok(_error instanceof InvoiceLockedError);
    hubSigning.$testReset();
  });
  test('[app-t173] a watched error still going up is deferred work, so the stop waits for it', async () => {
    config.load({ sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true' })] });
    const central = testTool.transport();
    central.answer = { on: ['velo.invoice.*'], off: [] };
    hub.use(central);
    await hub.start();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(central, 'send').mockImplementation(() => held);
    const before = backgroundWork.pending;
    const made = new InvoiceLockedError({ invoiceId: 1 });
    await testTool.until(() => backgroundWork.pending === before + 1);
    release();
    await backgroundWork.settle();
    assert.equal(backgroundWork.pending, 0);
    assert.equal(made.params['invoiceId'], 1);
  });

  test('[app-t185] the loop that ends the windows runs on an unreferenced timer, so it never keeps the process alive', async () => {
    config.load({
      sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true', HUB_ERRORS_WINDOW_MS: '37' })],
    });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['velo.invoice.*'], off: [] }));
    hub.use(central.transport());
    const timers = vi.spyOn(globalThis, 'setInterval');
    await hub.start();
    const made = [new InvoiceLockedError({ invoiceId: 1 }), new InvoiceLockedError()];
    await testTool.until(() => timers.mock.calls.some((c) => c[1] === 37));
    const index = timers.mock.calls.findIndex((c) => c[1] === 37);
    const timer = timers.mock.results[index]?.value as NodeJS.Timeout;
    assert.equal(timer.hasRef(), false);
    assert.equal(made.length, 2);
  });

  test('[app-t91] the errors of one name in a window go up as one message with their count', async () => {
    config.load({
      sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true', HUB_ERRORS_WINDOW_MS: '40' })],
    });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['velo.invoice.*'], off: [] }));
    hub.use(central.transport());
    await hub.start();
    const raised = (): ErrorRaised[] =>
      central.sent.filter((s) => s.channel === 'errors.raised').map((s) => s.data as ErrorRaised);
    const made = [1, 2, 3, 4, 5].map((invoiceId) => new InvoiceLockedError({ invoiceId }));
    testMatch.same(
      raised().map((r) => r.params),
      [{ invoiceId: 1 }],
    );
    await testTool.settle(150);
    const [first, folded] = raised();
    assert.equal(first?.count, undefined);
    testMatch.like(folded, {
      name: 'velo.invoice.InvoiceLockedError',
      params: { invoiceId: 5 },
      count: 4,
      firstAt: testMatch.anyOf(String),
    });
    // Nothing more once the flood is over: the window ends without a message.
    await testTool.settle(150);
    assert.equal(raised().length, 2);
    assert.equal(made.length, 5);
  });

  test('[app-t92] past the limit per second an error waits in its window instead of being lost', async () => {
    config.load({
      sources: [
        testTool.source({
          HUB_ERRORS_CAN_WATCH: 'true',
          HUB_ERRORS_WINDOW_MS: '20',
          HUB_ERRORS_MAX_PER_SECOND: '1',
        }),
      ],
    });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['velo.*'], off: [] }));
    hub.use(central.transport());
    await hub.start();
    const names = (): string[] =>
      central.sent
        .filter((s) => s.channel === 'errors.raised')
        .map((s) => (s.data as ErrorRaised).name);
    const made = [new InvoiceLockedError(), new ProductMissingError({ sku: 'a' })];
    testMatch.same(names(), ['velo.invoice.InvoiceLockedError']);
    await testTool.settle(1200);
    testMatch.same(names(), [
      'velo.invoice.InvoiceLockedError',
      'velo.product.ProductMissingError',
    ]);
    const product = central.sent.at(-1)?.data as ErrorRaised;
    testMatch.like(product, { params: { sku: 'a' }, count: 1 });
    assert.equal(made.length, 2);
  });

  test('[app-t93] a watcher that fails never replaces the error being made; it is warned about once', async () => {
    config.load({ sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true' })] });
    const central = MemoryHub.create();
    central.answer('errors.watched', () => ({ on: ['velo.*'], off: [] }));
    hub.use(central.transport());
    await hub.start();
    const lines = logger.$testCapture();
    vi.spyOn(hub, 'transportOf').mockImplementation(() => {
      throw new BaseError('transport lookup failed');
    });
    const first = new InvoiceLockedError({ invoiceId: 1 });
    const second = new ProductMissingError();
    assert.ok(first instanceof InvoiceLockedError);
    assert.ok(second instanceof ProductMissingError);
    assert.equal(
      lines.filter((l) => l.message === 'a watched error could not be looked at').length,
      1,
    );
  });

  test('[app-t212] a watch whose version is no whole number from 0 is skipped as a wrong shape', async () => {
    config.load({ sources: [testTool.source({ HUB_ERRORS_CAN_WATCH: 'true' })] });
    const central = testTool.transport();
    central.answer = { on: [], off: [] };
    hub.use(central);
    await hub.start();
    const changed = central.handlers.get('errors.watch-changed');
    // `JSON.parse('1e400')` is Infinity: such a version would block every later change.
    for (const version of [Number.POSITIVE_INFINITY, Number.NaN, -1, 1.5]) {
      await changed?.({ version, on: ['orders.*'] });
    }
    testMatch.same(errorHub.watched, []);
    await changed?.({ version: 2, on: ['orders.*'] });
    testMatch.same(errorHub.watched, ['orders.*']);
  });
});
