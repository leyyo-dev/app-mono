import {
  BaseError,
  builtin,
  DeveloperError,
  lifecycleExtensions,
  logger,
  registry,
  testResets,
  type AnyClass,
} from '@leyyo/core';
import { LocalEventTimeoutError } from './local-event-timeout.error.ts';

/**
 * How long `emit` waits for one listener by default (app-9): a listener that hangs never holds the
 * one who emits, such as the hub handing a change down.
 */
export const LOCAL_EVENT_TIMEOUT_MS = 30_000;

/** The longest delay a timer of Node waits; a longer one fires after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/** Options of `emit`. */
export interface EmitOptions {
  /** How long to wait for each listener, in milliseconds; `LOCAL_EVENT_TIMEOUT_MS` by default. */
  readonly timeoutMs?: number;
}

/** A name of a local event: dotted, every part kebab-case (`leyyo.i18n.catalog-changed`). */
const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$/;
/** A part of a pattern: a kebab-case part, `*` or `**`. */
const PATTERN_PART = /^([a-z][a-z0-9]*(-[a-z0-9]+)*|\*|\*\*)$/;

/**
 * A local event and the type of its data: `defineLocalEvent<{ names: string[] }>('…')`. The data
 * type lives only in TypeScript; the name is what listeners are found by.
 */
export interface LocalEvent<D> {
  readonly name: string;
  /** Never set; it only carries the data type. */
  readonly data?: D;
}

/** A listener of a local event; `name` is the event's, which a pattern's listener tells apart by. */
export type LocalListener<D> = (data: D, name: string) => Promise<void> | void;

/**
 * Events inside the process, the counterpart of NestJS's event emitter: the hub of an
 * application (leyyo/common-mono `docs/hooks.md`, section 6) hands what comes down to the
 * process through them, and the parts that keep a cache or a state listen. They live only in
 * memory: what must not be lost stays on a broker. Listeners are added with `on` or with
 * `@OnLocalEvent(event)` on a method of an injectable, which the lifecycle attaches at start and
 * removes at stop. A listener may take a pattern over the dotted names instead of one event, as
 * EventEmitter2 (`@nestjs/event-emitter`) allows: `*` is one part, `**` any number of parts, none
 * too (`leyyo.i18n.*`, `leyyo.**`, `**`).
 */
export interface LocalEvents {
  /**
   * Calls the listener for every event of this kind; returns what removes it.
   */
  on<D>(event: LocalEvent<D>, listener: LocalListener<D>): () => void;
  /**
   * Calls the listener for every event whose name the pattern matches (`leyyo.i18n.*`); the
   * pattern is checked here, when the listener registers. Returns what removes it.
   * @throws {DeveloperError} `leyyo.events.local-event.invalid-pattern` for a part that is not
   * kebab-case, `*` or `**`.
   */
  on(pattern: string, listener: LocalListener<unknown>): () => void;
  /**
   * Calls every listener of the event, all at once, in the context of the caller, and resolves
   * when all of them are done, waiting for each at most `timeoutMs` (`LOCAL_EVENT_TIMEOUT_MS`):
   * one that takes longer is logged with a `LocalEventTimeoutError` (`error`) and left running. A
   * listener that fails is logged (`error`) and the others go on; `emit` itself never rejects.
   * Without listeners it does nothing.
   */
  emit<D>(event: LocalEvent<D>, data: D, options?: EmitOptions): Promise<void>;
  /** The number of listeners of the event, those of the patterns that match it included. */
  count(event: LocalEvent<unknown>): number;
  /** Removes every listener. Only for tests. */
  $testReset(): void;
}

const log = logger.named('leyyo.events.LocalEvents');

/** A listener of a pattern, with the parts it matches by. */
interface PatternListener {
  readonly parts: readonly string[];
  readonly listener: LocalListener<unknown>;
}

class LocalEventsImpl implements LocalEvents {
  private readonly _listeners = new Map<string, Set<LocalListener<unknown>>>();
  private readonly _patterns = new Set<PatternListener>();

  on<D>(event: LocalEvent<D> | string, listener: LocalListener<D>): () => void {
    const own = listener as LocalListener<unknown>;
    if (typeof event === 'string') {
      const parts = localPattern.parse(event);
      if (parts.some((part) => part === '*' || part === '**')) {
        const entry: PatternListener = { parts, listener: own };
        this._patterns.add(entry);
        return () => {
          this._patterns.delete(entry);
        };
      }
    }
    const name = typeof event === 'string' ? event : event.name;
    const set = this._listeners.get(name) ?? new Set<LocalListener<unknown>>();
    set.add(own);
    this._listeners.set(name, set);
    return () => {
      set.delete(own);
      if (set.size === 0 && this._listeners.get(name) === set) {
        this._listeners.delete(name);
      }
    };
  }

  async emit<D>(event: LocalEvent<D>, data: D, options?: EmitOptions): Promise<void> {
    const listeners = this._listenersOf(event.name);
    if (listeners.length === 0) {
      return;
    }
    const timeoutMs = Math.min(
      Math.max(1, options?.timeoutMs ?? LOCAL_EVENT_TIMEOUT_MS),
      MAX_TIMER_MS,
    );
    await Promise.all(
      listeners.map(async (listener) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<'late'>((resolve) => {
          timer = setTimeout(() => {
            resolve('late');
          }, timeoutMs);
        });
        try {
          const end = await Promise.race([
            Promise.resolve().then(() => listener(data, event.name)),
            late,
          ]);
          if (end === 'late') {
            log.error(
              'a local event listener timed out',
              new LocalEventTimeoutError({ event: event.name, timeoutMs }),
              { event: event.name },
            );
          }
        } catch (e) {
          log.error('a local event listener failed', BaseError.cast(e), { event: event.name });
        } finally {
          clearTimeout(timer);
        }
      }),
    );
  }

  count(event: LocalEvent<unknown>): number {
    return this._listenersOf(event.name).length;
  }

  $testReset(): void {
    this._listeners.clear();
    this._patterns.clear();
  }

  /** The listeners of an event: those of its name, then those of the patterns that match it. */
  private _listenersOf(name: string): LocalListener<unknown>[] {
    const listeners = [...(this._listeners.get(name) ?? [])];
    if (this._patterns.size > 0) {
      const parts = name.split('.');
      for (const entry of this._patterns) {
        if (localPattern.matches(entry.parts, parts)) {
          listeners.push(entry.listener);
        }
      }
    }
    return listeners;
  }
}

/** Checks and matches the patterns of the listeners. */
class LocalPattern {
  /**
   * The parts of a pattern or a name.
   * @throws {DeveloperError} `leyyo.events.local-event.invalid-pattern` for another form.
   */
  parse(pattern: string): string[] {
    const parts = pattern.split('.');
    const isPattern = parts.some((part) => part === '*' || part === '**');
    if (!parts.every((part) => PATTERN_PART.test(part)) || (!isPattern && !NAME.test(pattern))) {
      throw new DeveloperError(
        'leyyo.events.local-event.invalid-pattern',
        'A local event pattern is dotted kebab-case, with * for one part and ** for any number',
        {
          pattern,
          hint: 'A listener matches event names part by part; a part is a kebab-case word, * or **.',
          fix: "Write it as 'leyyo.i18n.*' (one more part) or 'leyyo.**' (any number of parts).",
        },
      );
    }
    return parts;
  }

  /** Whether the parts of a pattern match those of a name, `**` taking any number of parts. */
  matches(pattern: readonly string[], name: readonly string[], at = 0, from = 0): boolean {
    if (at === pattern.length) {
      return from === name.length;
    }
    const part = pattern[at];
    if (part === '**') {
      for (let index = from; index <= name.length; index++) {
        if (this.matches(pattern, name, at + 1, index)) {
          return true;
        }
      }
      return false;
    }
    return (
      from < name.length &&
      (part === '*' || part === name[from]) &&
      this.matches(pattern, name, at + 1, from + 1)
    );
  }
}

const localPattern = new LocalPattern();

/** The local events of the process: `localEvents.emit(TEXTS_CHANGED, { names })`. */
export const localEvents: LocalEvents = new LocalEventsImpl();

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.events.local-events', () => {
  localEvents.$testReset();
});

/**
 * Defines a local event: its name is dotted, every part kebab-case, and starts with the FQN of
 * its package (`leyyo.i18n.catalog-changed`).
 * @throws {DeveloperError} `leyyo.events.local-event.invalid-name` for another form.
 */
export function defineLocalEvent<D>(name: string): LocalEvent<D> {
  if (!NAME.test(name)) {
    throw new DeveloperError(
      'leyyo.events.local-event.invalid-name',
      'A local event name is dotted kebab-case',
      {
        name,
        hint: 'Listeners find an event by its name; one form for every package keeps names apart and readable.',
        fix: "Name it after its package and what happened: defineLocalEvent('leyyo.i18n.catalog-changed').",
      },
    );
  }
  return { name };
}

const onLocalEventDef = builtin('leyyo.events.OnLocalEvent', () =>
  registry.define<string, 'method'>({
    fqn: 'leyyo.events.OnLocalEvent',
    targets: ['method'],
    requiresClass: [registry.get('leyyo.core.Injectable')],
    category: 'lifecycle',
    onDecorate(_name, context) {
      if (context.kind === 'method' && (context.private || context.static)) {
        throw new DeveloperError(
          'leyyo.events.local-event.invalid-listener',
          `@OnLocalEvent must be on a public instance method: ${String(context.name)}`,
          {
            member: String(context.name),
            hint: 'The lifecycle attaches the listener on the instance the container creates, so it is a public instance method.',
            fix: `Make ${String(context.name)} a public instance method: drop static and the # of a private name.`,
          },
        );
      }
    },
  }),
);

/**
 * Listens to a local event, or to the events a pattern matches (`@OnLocalEvent('leyyo.i18n.*')`),
 * with a method of an injectable; the lifecycle creates the instance at start, attaches the
 * listener before the ready hooks and removes it after the drain:
 * `@OnLocalEvent(CATALOG_CHANGED) clear(data: { names: string[] }) { ... }`. A method of a pattern
 * gets the event's name as its second argument.
 * @throws {DeveloperError} `leyyo.events.local-event.invalid-pattern` for a pattern of another
 * form, when the class is decorated.
 */
export const OnLocalEvent = onLocalEventDef.factory(<D>(event: LocalEvent<D> | string) => {
  if (typeof event === 'string') {
    localPattern.parse(event);
  }
  return onLocalEventDef.decorate(typeof event === 'string' ? event : event.name);
});

/** The listener methods of a class, by event name. */
function listenersOf(cls: AnyClass): { member: string; event: string }[] {
  return registry
    .decoratorsOf(cls, { def: onLocalEventDef })
    .flatMap((entry) =>
      entry.member === undefined ? [] : [{ member: entry.member, event: entry.options as string }],
    );
}

// The lifecycle attaches the `@OnLocalEvent` methods of the instances after the bootstrap hooks,
// so the ready hooks (a hub that starts) find them listening, and removes them after the drain.
lifecycleExtensions.add({
  name: 'leyyo.events.OnLocalEvent',
  attach: (container) => {
    const stops: (() => void)[] = [];
    for (const cls of container.order([...container.classesBy(onLocalEventDef)])) {
      const instance = container.get(cls) as Record<string, unknown>;
      for (const { member, event } of listenersOf(cls)) {
        const method = instance[member];
        if (typeof method === 'function') {
          stops.push(
            localEvents.on(event, (data: unknown, name: string) =>
              (method as (d: unknown, n: string) => Promise<void> | void).call(
                instance,
                data,
                name,
              ),
            ),
          );
        }
      }
    }
    return () => {
      for (const stop of stops.splice(0)) {
        stop();
      }
    };
  },
});
