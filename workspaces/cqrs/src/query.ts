import {
  builtin,
  defineHost,
  registry,
  stereotypes,
  testResets,
  type AnyClass,
  type UniversalDecorator,
} from '@leyyo/core';
import { CqrsBus, type HandlerEntryOptions } from './bus.ts';
import './stereotypes.ts';

/** Carries the result type of a query; only in TypeScript, never set. */
declare const QUERY_RESULT: unique symbol;

/**
 * The base of a query class; its type argument is what the handler returns:
 * `class GetOrder extends QueryDto<Order | undefined>`. It has no fields and no code; it only
 * lets `queries.ask` know the result type.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- R is a phantom type: it only carries the result type to queries.ask
export abstract class QueryDto<R> {
  declare readonly [QUERY_RESULT]?: R;
}

/** The result type of a query class: `QueryResultOf<GetOrder>` is `Order | undefined`. */
export type QueryResultOf<Q> = Q extends QueryDto<infer R> ? R : unknown;

/** What a query handler implements: `execute` answers the query, already validated. */
export interface QueryExecutor<Q extends QueryDto<unknown>> {
  /** Answers the query; it only reads, never changes state. */
  execute(query: Q): Promise<QueryResultOf<Q>> | QueryResultOf<Q>;
}

/** The queries of the process: `await queries.ask(getOrder)`. */
export interface QueryPool {
  /**
   * Asks a query of its one handler and resolves with its answer. The query is validated first
   * with the field rules of its class; every call writes a log line (`debug`), counts in
   * `cqrs_queries_total{name, result}` and `cqrs_query_duration_seconds{name}` (with
   * `@leyyo/app-infra`) and runs in a trace span of its own (with a tracer). It runs in the
   * context of the caller.
   * @throws {DeveloperError} `leyyo.cqrs.unknown-message` for a query without a handler.
   * @throws {ValidationError} when the query does not pass its field rules.
   */
  ask<R>(query: QueryDto<R>): Promise<R>;
  /** Whether the query class has a handler; `false` before the application starts. */
  has(query: AnyClass): boolean;
  /** Only for tests: forgets the handlers and the query classes so far. */
  $testReset(): void;
}

const queryDef = builtin('leyyo.cqrs.Query', () =>
  registry.define({ fqn: 'leyyo.cqrs.Query', targets: ['class'] }),
);

const queryHandlerDef = builtin('leyyo.cqrs.QueryHandler', () => {
  registry.defineContext('query');
  return defineHost<HandlerEntryOptions>({
    fqn: 'leyyo.cqrs.QueryHandler',
    context: 'query',
    stereotype: 'query-handler',
  });
});

/**
 * Marks a DTO class as a query: a question that only reads. Its fields carry the rules of
 * `@leyyo/core` (`@Field`), which `queries.ask` checks first.
 * ```ts
 * @Query()
 * export class GetOrder extends QueryDto<Order | undefined> {
 *   @Field('string') orderId!: string;
 * }
 * ```
 */
export const Query = queryDef.factory((): UniversalDecorator => (value, context) => {
  queryDef.decorate(undefined)(value, context);
  context.addInitializer(function (this: unknown) {
    stereotypes.$leyyo.mark(this as object, 'dto', { sub: 'query' });
  });
});

/**
 * The one handler of a query class, created by the container like a service:
 * ```ts
 * @QueryHandler(GetOrder)
 * export class GetOrderHandler implements QueryExecutor<GetOrder> {
 *   private readonly _orders = inject(OrderRepo);
 *   execute(query: GetOrder): Promise<Order | undefined> { return this._orders.find(query.orderId); }
 * }
 * ```
 * A query with no handler, or with two, fails the start of the application.
 */
export const QueryHandler = queryHandlerDef.factory(
  <Q extends QueryDto<unknown>>(
    query: abstract new () => Q,
  ): ((
    value: abstract new (...args: never[]) => QueryExecutor<Q>,
    context: ClassDecoratorContext,
  ) => void) => queryHandlerDef.decorate({ message: query }),
);

class QueryPoolImpl implements QueryPool {
  /** The bus; the lifecycle mounts it. */
  readonly bus = new CqrsBus({
    kind: 'query',
    messageDef: () => queryDef,
    handlerDef: () => queryHandlerDef,
    level: 'debug',
  });

  async ask<R>(query: QueryDto<R>): Promise<R> {
    return (await this.bus.dispatch(query)) as R;
  }

  has(query: AnyClass): boolean {
    return this.bus.has(query);
  }

  $testReset(): void {
    this.bus.$testReset();
  }
}

/** The queries of the process. */
export const queries: QueryPool = new QueryPoolImpl();

/**
 * The bus of the queries, for the lifecycle.
 * @internal
 */
export const queryBus: CqrsBus = (queries as QueryPoolImpl).bus;

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.cqrs.queries', () => {
  queries.$testReset();
});
