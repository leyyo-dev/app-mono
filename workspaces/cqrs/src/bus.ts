import {
  BaseError,
  DeveloperError,
  logger,
  parseInput,
  registry,
  tracing,
  ValidationError,
  type AnyClass,
  type Container,
  type DecoratorRef,
  type Logger,
} from '@leyyo/core';
import { cqrsMetrics, type CqrsKind, type CqrsResult } from './metrics.ts';

/** The options of a handler decorator as stored. */
export interface HandlerEntryOptions {
  /** The command or query class it handles. */
  readonly message: AnyClass;
  /** Whether it runs inside the transaction of `commands.configure`; only for commands. */
  readonly transaction?: boolean;
}

/** Runs the work of a command inside a transaction of the application. */
export type CommandTransaction = <R>(work: () => Promise<R>) => Promise<R>;

/** What a bus is about: its kind and the decorators of its messages and handlers. */
export interface BusSpec {
  readonly kind: CqrsKind;
  /** `@Command` or `@Query`. */
  readonly messageDef: () => DecoratorRef;
  /** `@CommandHandler` or `@QueryHandler`. */
  readonly handlerDef: () => DecoratorRef;
  /** The level of the line of a handled call: `info` for commands, `debug` for queries. */
  readonly level: 'info' | 'debug';
}

/** A handler instance; its `execute` is checked at mount. */
interface Executor {
  execute(message: unknown): unknown;
}

/** The handler of one message class, ready to run. */
interface Route {
  readonly name: string;
  readonly handler: string;
  readonly instance: Executor;
  readonly isTransactional: boolean;
}

/**
 * The bus of one kind (commands or queries): finds the one handler of every message at start and
 * runs a call through validation, the handler (inside the transaction when asked), a log line,
 * the metrics and a trace span. `commands` and `queries` are its two instances.
 */
export class CqrsBus {
  private readonly _spec: BusSpec;
  private readonly _log: Logger;
  private readonly _routes = new Map<AnyClass, Route>();
  // Message classes of earlier tests, left out of the `no-handler` check after `$testReset`.
  private readonly _forgotten = new WeakSet<AnyClass>();
  private _transaction: CommandTransaction | undefined;
  private _isMounted = false;

  constructor(spec: BusSpec) {
    this._spec = spec;
    this._log = logger.named(`leyyo.cqrs.${spec.kind === 'command' ? 'commands' : 'queries'}`);
  }

  /** Whether the class has a handler; `false` before the application starts. */
  has(message: AnyClass): boolean {
    return this._routes.has(message);
  }

  /** The transaction of the transactional command handlers. */
  useTransaction(transaction: CommandTransaction | undefined): void {
    this._transaction = transaction;
  }

  /**
   * Finds the handler of every message among the classes of the container and creates them; the
   * lifecycle calls it at start, after the bootstrap hooks.
   * @throws {DeveloperError} `leyyo.cqrs.not-a-message`, `leyyo.cqrs.duplicate-handler`,
   * `leyyo.cqrs.no-execute`, `leyyo.cqrs.no-transaction`, `leyyo.cqrs.no-handler`.
   */
  mount(container: Container): void {
    const { kind } = this._spec;
    const messageDef = this._spec.messageDef();
    const handlerDef = this._spec.handlerDef();
    const owners = new Map<AnyClass, { cls: AnyClass; options: HandlerEntryOptions }>();
    for (const cls of container.classesBy(handlerDef)) {
      const [entry] = registry.decoratorsOf(cls, { def: handlerDef });
      const options = entry?.options as HandlerEntryOptions;
      const { message } = options;
      if (registry.decoratorsOf(message, { def: messageDef }).length === 0) {
        throw new DeveloperError(
          'leyyo.cqrs.not-a-message',
          `${cls.name} handles ${message.name}, which is not a ${kind} class`,
          {
            kind,
            handler: cls.name,
            message: message.name,
            hint: `A ${kind} handler takes a class marked @${this._decorator()}(); the mark makes it a DTO whose fields are validated.`,
            fix: `Put @${this._decorator()}() on ${message.name}, or give @${this._decorator()}Handler the right class.`,
          },
        );
      }
      const other = owners.get(message);
      if (other !== undefined) {
        throw new DeveloperError(
          'leyyo.cqrs.duplicate-handler',
          `${message.name} is handled by both ${other.cls.name} and ${cls.name}`,
          {
            kind,
            message: message.name,
            handlers: [other.cls.name, cls.name],
            hint: `A ${kind} has exactly one handler, so every call reaches one place.`,
            fix: `Keep one @${this._decorator()}Handler(${message.name}) class; move what the other does into it or into a ${kind} of its own.`,
          },
        );
      }
      if (typeof (cls.prototype as Partial<Executor>).execute !== 'function') {
        throw new DeveloperError('leyyo.cqrs.no-execute', `${cls.name} has no execute method`, {
          kind,
          handler: cls.name,
          hint: `A ${kind} handler runs its ${kind} in execute(${kind}).`,
          fix: `Add execute(${kind}: ${message.name}) to ${cls.name}.`,
        });
      }
      if (options.transaction === true && this._transaction === undefined) {
        throw new DeveloperError(
          'leyyo.cqrs.no-transaction',
          `${cls.name} asks for a transaction, but none is configured`,
          {
            handler: cls.name,
            hint: 'The package opens no transaction itself; the application tells it how, once.',
            fix: 'Call commands.configure({ transaction: (work) => db.transaction(work) }) before the application starts, or drop { transaction: true }.',
          },
        );
      }
      owners.set(message, { cls, options });
    }
    const missing = registry
      .classesBy(messageDef)
      .filter((cls) => !owners.has(cls) && !this._forgotten.has(cls));
    if (missing.length > 0) {
      const names = missing.map((cls) => cls.name);
      throw new DeveloperError(
        'leyyo.cqrs.no-handler',
        `No handler for the ${kind} classes ${names.join(', ')}`,
        {
          kind,
          messages: names,
          hint: `A ${kind} has exactly one handler; without one, sending it could only fail.`,
          fix: `Add a handler for each:\n@${this._decorator()}Handler(${names[0] ?? ''})\nexport class ${names[0] ?? ''}Handler {\n  execute(${kind}: ${names[0] ?? ''}) { ... }\n}\nor delete the ${kind} classes nothing uses.`,
        },
      );
    }
    for (const [message, { cls, options }] of owners) {
      this._routes.set(message, {
        name: message.name,
        handler: cls.name,
        instance: container.get(cls) as Executor,
        isTransactional: options.transaction === true,
      });
    }
    this._isMounted = true;
  }

  /** Forgets the handlers; the lifecycle calls it after the drain hooks. */
  unmount(): void {
    this._routes.clear();
    this._isMounted = false;
  }

  /**
   * Runs one call: validates the message with the field rules of its class, runs its handler
   * (inside the transaction when the handler asks for one), writes a log line, counts it and
   * traces it.
   * @throws {DeveloperError} `leyyo.cqrs.unknown-message` for a message without a handler.
   * @throws {ValidationError} when the message does not pass the field rules of its class.
   */
  async dispatch(message: object): Promise<unknown> {
    const cls = (message as { constructor: AnyClass }).constructor;
    const route = this._routes.get(cls);
    if (route === undefined) {
      throw this._unknown(cls);
    }
    const { kind } = this._spec;
    const started = performance.now();
    const span = tracing.start(`${kind} ${route.name}`);
    const run = async (): Promise<unknown> => {
      const input = parseInput(message, cls);
      const work = (): Promise<unknown> =>
        Promise.resolve().then(() => route.instance.execute(input));
      return route.isTransactional && this._transaction !== undefined
        ? this._transaction(work)
        : work();
    };
    const fields = { [kind]: route.name, handler: route.handler };
    try {
      const result = await (span === undefined ? run() : span.within(run));
      const seconds = (performance.now() - started) / 1000;
      tracing.end(span);
      cqrsMetrics.called(kind, route.name, 'ok', seconds);
      this._log[this._spec.level](`${kind} handled`, { ...fields, durationMs: seconds * 1000 });
      return result;
    } catch (e) {
      const error = BaseError.cast(e);
      const seconds = (performance.now() - started) / 1000;
      const result: CqrsResult = error instanceof ValidationError ? 'invalid' : 'failed';
      tracing.end(span, error);
      cqrsMetrics.called(kind, route.name, result, seconds);
      // The error itself is logged once, by whoever handles it; here only its name.
      this._log[this._spec.level](`${kind} ${result}`, {
        ...fields,
        durationMs: seconds * 1000,
        error: error.name,
      });
      throw error;
    }
  }

  /** Only for tests: forgets the handlers, the transaction and the message classes so far. */
  $testReset(): void {
    this.unmount();
    this._transaction = undefined;
    for (const cls of registry.classesBy(this._spec.messageDef())) {
      this._forgotten.add(cls);
    }
  }

  /** `Command` or `Query`. */
  private _decorator(): string {
    return this._spec.kind === 'command' ? 'Command' : 'Query';
  }

  /** The error of a message the bus cannot send. */
  private _unknown(cls: AnyClass): DeveloperError {
    const { kind } = this._spec;
    const call = kind === 'command' ? 'commands.send' : 'queries.ask';
    const name = typeof cls === 'function' ? cls.name : 'Object';
    const isMessage =
      typeof cls === 'function' &&
      registry.decoratorsOf(cls, { def: this._spec.messageDef() }).length > 0;
    return new DeveloperError(
      'leyyo.cqrs.unknown-message',
      `${call} got ${name}, which has no ${kind} handler`,
      {
        kind,
        message: name,
        hint: this._isMounted
          ? `${call} takes an instance of a @${this._decorator()}() class that has a handler.`
          : `The handlers are found when the application starts; ${call} works after lifecycle.start().`,
        fix: !this._isMounted
          ? `Send it once the application has started (from a handler, a controller or an @OnReady hook), not at import or in a bootstrap hook.`
          : isMessage
            ? `Make the handler of ${name} visible to the container of the application.`
            : `Send an instance of a @${this._decorator()}() class with a handler (new ${kind === 'command' ? 'CreateOrder' : 'GetOrder'}() with its fields set), not a plain object.`,
      },
    );
  }
}
