import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, Injectable, OnReady, runInScope, asl } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { defineLocalEvent, localEvents, OnLocalEvent } from '@leyyo/app-events';

const CHANGED = defineLocalEvent<{ names: string[] }>('leyyo.test.catalog-changed');

afterEach(() => {
  localEvents.$testReset();
});

describe('local events', () => {
  test('[app-t71] every listener gets the data; a removed one does not', async () => {
    const seen: string[] = [];
    localEvents.on(CHANGED, (d) => {
      seen.push(`a:${d.names.join(',')}`);
    });
    const stop = localEvents.on(CHANGED, async (d) => {
      await Promise.resolve();
      seen.push(`b:${d.names.join(',')}`);
    });
    assert.equal(localEvents.count(CHANGED), 2);
    await localEvents.emit(CHANGED, { names: ['x'] });
    stop();
    await localEvents.emit(CHANGED, { names: ['y'] });
    testMatch.same(seen, ['a:x', 'b:x', 'a:y']);
    assert.equal(localEvents.count(CHANGED), 1);
  });

  test('[app-t72] a failing listener is logged and the others go on; emit never rejects', async () => {
    const seen: string[] = [];
    localEvents.on(CHANGED, () => {
      throw new Error('broken');
    });
    localEvents.on(CHANGED, () => {
      seen.push('ok');
    });
    await assert.doesNotReject(localEvents.emit(CHANGED, { names: [] }));
    testMatch.same(seen, ['ok']);
    await localEvents.emit(defineLocalEvent('leyyo.test.nobody-listens'), {});
  });

  test('[app-t73] listeners run in the context of the caller', async () => {
    const kinds: string[] = [];
    localEvents.on(CHANGED, () => {
      kinds.push(asl.kind ?? '');
    });
    await runInScope('test', () => localEvents.emit(CHANGED, { names: [] }));
    testMatch.same(kinds, ['test']);
  });

  test('[app-t74] a name that is not dotted kebab-case is a developer error', () => {
    for (const name of ['changed', 'Leyyo.test.changed', 'leyyo.test.Changed', 'leyyo..x']) {
      assert.throws(() => defineLocalEvent(name), DeveloperError, name);
    }
  });
});

describe('@OnLocalEvent', () => {
  test('[app-t75] the lifecycle attaches the methods before the ready hooks and removes them at stop', async () => {
    const seen: string[] = [];
    @Injectable()
    class TextCache {
      @OnLocalEvent(CHANGED)
      clear(data: { names: string[] }): void {
        seen.push(`clear:${data.names.join(',')}`);
      }
    }
    @Injectable()
    class Hub {
      @OnReady()
      async start(): Promise<void> {
        await localEvents.emit(CHANGED, { names: ['at-ready'] });
      }
    }
    const lifecycle = testTool.lifecycle([TextCache, Hub]);
    await lifecycle.start();
    await localEvents.emit(CHANGED, { names: ['running'] });
    await lifecycle.stop();
    await localEvents.emit(CHANGED, { names: ['stopped'] });
    testMatch.same(seen, ['clear:at-ready', 'clear:running']);
  });

  test('[app-t76] only a public instance method listens', () => {
    const call = vi.fn(() => {
      @Injectable()
      class Bad {
        @OnLocalEvent(CHANGED)
        static clear(): void {
          throw new Error('never called');
        }
      }
      return Bad;
    });
    assert.throws(call, DeveloperError);
  });
});
