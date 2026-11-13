import {
  builtin,
  defineHost,
  registry,
  stereotypes,
  testResets,
  type AnyClass,
  type UniversalDecorator,
} from '@leyyo/core';
import { CqrsBus, type CommandTransaction, type HandlerEntryOptions } from './bus.ts';
import './stereotypes.ts';

/** Carries the result type of a command; only in TypeScript, never set. */
declare const COMMAND_RESULT: unique symbol;

/**
 * The base of a command class; its type argument is what the handler returns, at most one value
 * (the id of a new record) or nothing: `class CreateOrder extends CommandDto<string>`. It has no
 * fields and no code; it only lets `commands.send` know the result type.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- R is a phantom type: it only carries the result type to commands.send
export abstract class CommandDto<R = void> {
  declare readonly [COMMAND_RESULT]?: R;
}

/** The result type of a command class: `CommandResultOf<CreateOrder>` is `string`. */
export type CommandResultOf<C> = C extends CommandDto<infer R> ? R : unknown;

/**
 * What a command handler implements: `execute` runs the command, already validated, and returns
 * at most one value.
 */
export interface CommandExecutor<C extends CommandDto<unknown>> {
  /** Runs the command; it may change state and publish events. */
  execute(command: C): Promise<CommandResultOf<C>> | CommandResultOf<C>;
}

/** Options of `@CommandHandler`. */
export interface CommandHandlerOptions {
  /**
   * Runs the command inside the transaction of `commands.configure({ transaction })`; the
   * application fails to start when none is configured.
   */
  readonly transaction?: boolean;
}

/** Options of `commands.configure`. */
export interface CommandOptions {
  /**
   * How a transaction runs: it calls `work` inside one and commits when it resolves, rolls back
   * when it rejects. Used by the handlers with `{ transaction: true }`, e.g.
   * `(work) => database.transaction(() => work())`.
   */
  readonly transaction?: CommandTransaction;
}

/** The commands of the process: `await commands.send(createOrder)`. */
export interface CommandPool {
  /** Sets how the transactional handlers run; call it before the application starts. */
  configure(options: CommandOptions): void;
  /**
   * Sends a command to its one handler and resolves with what it returns. The command is
   * validated first with the field rules of its class; every call writes a log line (`info`),
   * counts in `cqrs_commands_total{name, result}` and `cqrs_command_duration_seconds{name}` (with
   * `@leyyo/app-infra`) and runs in a trace span of its own (with a tracer). It runs in the
   * context of the caller, which keeps its correlation id.
   * @throws {DeveloperError} `leyyo.cqrs.unknown-message` for a command without a handler.
   * @throws {ValidationError} when the command does not pass its field rules.
   */
  send<R>(command: CommandDto<R>): Promise<R>;
  /** Whether the command class has a handler; `false` before the application starts. */
  has(command: AnyClass): boolean;
  /** Only for tests: forgets the handlers, the transaction and the command classes so far. */
  $testReset(): void;
}

const commandDef = builtin('leyyo.cqrs.Command', () =>
  registry.define({ fqn: 'leyyo.cqrs.Command', targets: ['class'] }),
);

const commandHandlerDef = builtin('leyyo.cqrs.CommandHandler', () => {
  registry.defineContext('command');
  return defineHost<HandlerEntryOptions>({
    fqn: 'leyyo.cqrs.CommandHandler',
    context: 'command',
    stereotype: 'command-handler',
  });
});

/**
 * Marks a DTO class as a command: something to do, which may change state. Its fields carry the
 * rules of `@leyyo/core` (`@Field`), which `commands.send` checks first.
 * ```ts
 * @Command()
 * export class CreateOrder extends CommandDto<string> {
 *   @Field('string') customerId!: string;
 * }
 * ```
 */
export const Command = commandDef.factory((): UniversalDecorator => (value, context) => {
  commandDef.decorate(undefined)(value, context);
  context.addInitializer(function (this: unknown) {
    stereotypes.$leyyo.mark(this as object, 'dto', { sub: 'command' });
  });
});

/**
 * The one handler of a command class, created by the container like a service:
 * ```ts
 * @CommandHandler(CreateOrder)
 * export class CreateOrderHandler implements CommandExecutor<CreateOrder> {
 *   private readonly _orders = inject(OrderRepo);
 *   async execute(command: CreateOrder): Promise<string> { ... }
 * }
 * ```
 * A command with no handler, or with two, fails the start of the application.
 */
export const CommandHandler = commandHandlerDef.factory(
  <C extends CommandDto<unknown>>(
    command: abstract new () => C,
    options: CommandHandlerOptions = {},
  ): ((
    value: abstract new (...args: never[]) => CommandExecutor<C>,
    context: ClassDecoratorContext,
  ) => void) => commandHandlerDef.decorate({ ...options, message: command }),
);

class CommandPoolImpl implements CommandPool {
  /** The bus; the lifecycle mounts it. */
  readonly bus = new CqrsBus({
    kind: 'command',
    messageDef: () => commandDef,
    handlerDef: () => commandHandlerDef,
    level: 'info',
  });

  configure(options: CommandOptions): void {
    this.bus.useTransaction(options.transaction);
  }

  async send<R>(command: CommandDto<R>): Promise<R> {
    return (await this.bus.dispatch(command)) as R;
  }

  has(command: AnyClass): boolean {
    return this.bus.has(command);
  }

  $testReset(): void {
    this.bus.$testReset();
  }
}

/** The commands of the process. */
export const commands: CommandPool = new CommandPoolImpl();

/**
 * The bus of the commands, for the lifecycle.
 * @internal
 */
export const commandBus: CqrsBus = (commands as CommandPoolImpl).bus;

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.cqrs.commands', () => {
  commands.$testReset();
});
