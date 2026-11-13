<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░██████  ░████████ ░████████         ░███████  ░████████░██░████░███████
      ░██ ░██    ░██░██    ░██░██████░██    ░██░██    ░██░███   ░██
 ░███████ ░██    ░██░██    ░██       ░██       ░██    ░██░██     ░███████
░██   ░██ ░███   ░██░███   ░██       ░██    ░██░██   ░███░██           ░██
 ░█████░██░██░█████ ░██░█████         ░███████  ░█████░██░██     ░███████
          ░██       ░██                               ░██
          ░██       ░██                               ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/app-cqrs

Commands and queries, apart from each other. A command is something to do: it may change state
and returns at most one value (the id of a new record). A query only reads and returns its
answer. Each has exactly one handler, which the container creates like a service.

```ts
import { Field, inject } from '@leyyo/core';
import {
  Command,
  CommandDto,
  CommandHandler,
  commands,
  queries,
  Query,
  QueryDto,
  QueryHandler,
  type CommandExecutor,
  type QueryExecutor,
} from '@leyyo/app-cqrs';

@Command()
export class CreateOrder extends CommandDto<string> {
  @Field('string') customerId!: string;
}

@CommandHandler(CreateOrder, { transaction: true })
export class CreateOrderHandler implements CommandExecutor<CreateOrder> {
  private readonly _orders = inject(OrderRepo);
  async execute(command: CreateOrder): Promise<string> {
    return (await this._orders.insert({ customerId: command.customerId })).id;
  }
}

@Query()
export class GetOrder extends QueryDto<Order | undefined> {
  @Field('string') orderId!: string;
}

@QueryHandler(GetOrder)
export class GetOrderHandler implements QueryExecutor<GetOrder> {
  private readonly _orders = inject(OrderRepo);
  execute(query: GetOrder): Promise<Order | undefined> {
    return this._orders.find(query.orderId);
  }
}

const id = await commands.send(Object.assign(new CreateOrder(), { customerId: 'c-1' })); // string
const order = await queries.ask(Object.assign(new GetOrder(), { orderId: id })); // Order | undefined
```

- `CommandDto<R>` and `QueryDto<R>` carry the result type only; they add no field and no code.
  `CommandExecutor<C>` and `QueryExecutor<Q>` check the handler's `execute` against it.
- At start (after the bootstrap hooks) the lifecycle finds the handlers: a command or query class
  with no handler, a second handler, a handler of a class without `@Command()` / `@Query()`, a
  handler without `execute`, or `{ transaction: true }` without a configured transaction fails
  the start (`DeveloperError` `leyyo.cqrs.no-handler`, `duplicate-handler`, `not-a-message`,
  `no-execute`, `no-transaction`). Sending a message without a handler, before the start or a
  plain object, is `leyyo.cqrs.unknown-message`.
- A call runs in the context of the caller (its correlation id, its user): the message is
  validated with the field rules of its class first (`ValidationError` of `@leyyo/core`, the
  handler is not called), then the handler runs. Every call writes a line (`info` for commands,
  `debug` for queries) with the message name, the handler and the duration; a failure adds only
  the error name, the error itself is logged once by whoever handles it.
- When the application has imported `@leyyo/app-infra`, the calls are counted:
  `cqrs_commands_total{name, result}`, `cqrs_command_duration_seconds{name}`,
  `cqrs_queries_total{name, result}`, `cqrs_query_duration_seconds{name}`; `result` is `ok`,
  `invalid` (the field rules refused it) or `failed`. Labels hold the class name, never the
  fields. With a tracer (`@leyyo/app-otel`) every call in a context runs in a span of its own,
  `command CreateOrder`, a child of the caller's span.

## Transactions

The package opens no transaction itself. The application tells it once how one runs; the
handlers marked `{ transaction: true }` then run inside it, after the validation:

```ts
// `database` stands for the data source of the application and its own transaction call.
commands.configure({ transaction: (work) => database.transaction(work) });
```

The function calls `work` inside a transaction, commits when it resolves and rolls back when it
rejects. Queries never take part in one.

## Events

There is no event bus here. A command handler publishes what happened through the existing ways:
the outbox of an entity (written in the same transaction as the record), a broker producer of
leyyo/broker-mono, or `localEvents` of `@leyyo/app-events` for the parts of the same process.

## Later

Sending a command to another service (through a queue, or over HTTP and waiting for its result)
is a later phase (todo [8] of leyyo/app-mono).
