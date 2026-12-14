import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, Injectable, OnReady, runInScope, asl, logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  defineLocalEvent,
  LOCAL_EVENT_TIMEOUT_MS,
  localEvents,
  OnLocalEvent,
} from '@leyyo/app-events';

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

describe('patterns', () => {
  test('[app-t198] * matches one part, ** any number; the listener gets the name', async () => {
    const seen: string[] = [];
    localEvents.on('leyyo.test.*', (_d, name) => {
      seen.push(`one:${name}`);
    });
    localEvents.on('leyyo.**', (_d, name) => {
      seen.push(`any:${name}`);
    });
    const stop = localEvents.on('**', (_d, name) => {
      seen.push(`all:${name}`);
    });
    await localEvents.emit(CHANGED, { names: [] });
    await localEvents.emit(defineLocalEvent('leyyo.test.deep.changed'), {});
    await localEvents.emit(defineLocalEvent('other.changed'), {});
    stop();
    await localEvents.emit(defineLocalEvent('other.gone'), {});
    testMatch.same(seen, [
      'one:leyyo.test.catalog-changed',
      'any:leyyo.test.catalog-changed',
      'all:leyyo.test.catalog-changed',
      'any:leyyo.test.deep.changed',
      'all:leyyo.test.deep.changed',
      'all:other.changed',
    ]);
    assert.equal(localEvents.count(CHANGED), 2);
  });

  test('[app-t199] a failing pattern listener is logged and the others go on', async () => {
    const seen: string[] = [];
    localEvents.on('leyyo.test.*', () => {
      throw new Error('broken');
    });
    localEvents.on(CHANGED, () => {
      seen.push('exact');
    });
    localEvents.on('**', () => {
      seen.push('all');
    });
    await assert.doesNotReject(localEvents.emit(CHANGED, { names: [] }));
    testMatch.same(seen, ['exact', 'all']);
  });

  test('[app-t200] a pattern of another form is a developer error when the listener registers', () => {
    for (const pattern of ['leyyo.*x', 'leyyo..*', 'Leyyo.*', 'leyyo.***', 'changed', '']) {
      assert.throws(() => localEvents.on(pattern, () => undefined), DeveloperError, pattern);
    }
    assert.throws(() => {
      @Injectable()
      class Bad {
        @OnLocalEvent('leyyo.test.?')
        clear(): void {
          return undefined;
        }
      }
      return Bad;
    }, DeveloperError);
  });

  test('[app-t201] @OnLocalEvent takes a pattern; the method gets the data and the name', async () => {
    const seen: string[] = [];
    @Injectable()
    class Audit {
      @OnLocalEvent('leyyo.test.*')
      record(_data: unknown, name: string): void {
        seen.push(name);
      }
    }
    const lifecycle = testTool.lifecycle([Audit]);
    await lifecycle.start();
    await localEvents.emit(CHANGED, { names: [] });
    await lifecycle.stop();
    await localEvents.emit(CHANGED, { names: [] });
    testMatch.same(seen, ['leyyo.test.catalog-changed']);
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

  test('[app-t210] emit waits for a listener at most its time; a hung one is logged and left running', async () => {
    vi.useFakeTimers();
    try {
      const lines = logger.$testCapture();
      const seen: string[] = [];
      localEvents.on(CHANGED, () => new Promise<void>(() => undefined));
      localEvents.on(CHANGED, () => {
        seen.push('quick');
      });
      const emitted = localEvents.emit(CHANGED, { names: ['a'] }, { timeoutMs: 50 });
      let isDone = false;
      void emitted.then(() => {
        isDone = true;
      });
      await vi.advanceTimersByTimeAsync(49);
      assert.equal(isDone, false);
      await vi.advanceTimersByTimeAsync(1);
      await emitted;
      testMatch.same(seen, ['quick']);
      testMatch.like(lines.find((l) => l.message === 'a local event listener timed out')?.error, {
        name: 'leyyo.events.LocalEventTimeoutError',
      });
      assert.equal(LOCAL_EVENT_TIMEOUT_MS, 30_000);
    } finally {
      vi.useRealTimers();
      logger.$testReset();
    }
  });
});
