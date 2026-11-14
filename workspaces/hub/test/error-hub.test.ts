import { afterEach, describe, expect, it } from 'vitest';
import { BaseError, config, ErrorDef, hub, MultipleError, testResets } from '@leyyo/core';
import { errorHub, hubAreas, type ErrorRaised } from '@leyyo/app-hub';
import { FakeTransport, source } from './support.ts';

hubAreas.errors();

afterEach(async () => {
  await hub.stop();
  await testResets.$testRun();
});

@ErrorDef({ fqn: 'com.acme.invoice.InvoiceLockedError' })
class InvoiceLockedError extends BaseError {}

@ErrorDef({ fqn: 'com.acme.product.ProductMissingError' })
class ProductMissingError extends BaseError {}

describe('[1.1] watched errors', () => {
  it('[1.1.1] the errors named on go up when they are created, off stops them, the start takes the whole list', async () => {
    config.load({ sources: [source({})] });
    const central = new FakeTransport();
    central.answer = { on: ['com.acme.invoice.*'], off: [] };
    hub.use(central);
    await hub.start();
    expect(central.asked).toContain('errors.watched');
    expect(errorHub.watched).toEqual(['com.acme.invoice.*']);
    const raised = (): string[] =>
      central.sent
        .filter((s) => s.channel === 'errors.raised')
        .map((s) => (s.data as { name: string }).name);
    const _first = new InvoiceLockedError({ invoiceId: 7 });
    const _other = new ProductMissingError();
    expect(raised()).toEqual(['com.acme.invoice.InvoiceLockedError']);
    expect(central.sent.find((s) => s.channel === 'errors.raised')?.data).toMatchObject({
      message: '',
      params: { invoiceId: 7 },
    });
    const change = central.handlers.get('errors.watch-changed');
    await change?.({
      on: ['com.acme.product.ProductMissingError', 'not valid!'],
      off: ['com.acme.invoice.*'],
    });
    expect(errorHub.watched).toEqual(['com.acme.product.ProductMissingError']);
    const _again = new InvoiceLockedError();
    const _wrapped = ProductMissingError.from(new Error('gone'));
    expect(raised()).toEqual([
      'com.acme.invoice.InvoiceLockedError',
      'com.acme.product.ProductMissingError',
    ]);
    await change?.({ service: 'another-service', on: ['*'] });
    await change?.({ off: ['com.acme.product.ProductMissingError'] });
    expect(errorHub.watched).toEqual([]);
    expect([_first, _other, _again, _wrapped].length).toBe(4);
  });

  it('[1.1.2] an error made from one told of already is not told again, however deep', async () => {
    config.load({ sources: [source({})] });
    const central = new FakeTransport();
    central.answer = { on: ['com.acme.*'], off: [] };
    hub.use(central);
    await hub.start();
    const first = new InvoiceLockedError({ invoiceId: 7 });
    const again = ProductMissingError.from(first);
    const deeper = InvoiceLockedError.from(BaseError.from(again));
    const cast = ProductMissingError.cast(first);
    const fresh = ProductMissingError.from(new Error('gone'));
    const raised = central.sent
      .filter((s) => s.channel === 'errors.raised')
      .map((s) => (s.data as { name: string }).name);
    expect(raised).toEqual([
      'com.acme.invoice.InvoiceLockedError',
      'com.acme.product.ProductMissingError',
    ]);
    expect([again, deeper, cast, fresh].length).toBe(4);
  });

  it('[1.1.3] an error goes up as it leaves the service, with the items of a multiple error', async () => {
    config.load({ sources: [source({})] });
    const central = new FakeTransport();
    central.answer = { on: ['*'], off: [] };
    hub.use(central);
    await hub.start();
    const multiple = MultipleError.of([
      new InvoiceLockedError({ invoiceId: 1 }),
      new ProductMissingError({ sku: 'a' }),
    ]);
    const sent = central.sent
      .filter((s) => s.channel === 'errors.raised')
      .map((s) => s.data as ErrorRaised);
    const told = sent.find((r) => r.items !== undefined);
    expect(told?.items?.map((i) => [i.name, i.params])).toEqual([
      ['com.acme.invoice.InvoiceLockedError', { invoiceId: 1 }],
      ['com.acme.product.ProductMissingError', { sku: 'a' }],
    ]);
    expect(told).toMatchObject({
      pod: expect.any(String) as string,
      at: expect.any(String) as string,
    });
    expect(multiple.name).toBeDefined();
  });

  it('[1.1.4] errors the transport creates while telling one are not watched: no loop', async () => {
    config.load({ sources: [source({})] });
    const central = new FakeTransport();
    central.answer = { on: ['com.acme.*'], off: [] };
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
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sends).toBe(1);
    expect(error.params).toMatchObject({ invoiceId: 7 });
    // Outside a send the watcher hears again.
    made.push(new ProductMissingError());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sends).toBe(2);
    expect(made.length).toBe(3);
  });
});
