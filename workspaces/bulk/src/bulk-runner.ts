import { STATUS_CODES } from 'node:http';
import type { BulkEntry, BulkRequestBody, BulkResponseBody, BulkResult } from '@leyyo/app-types';
import type { HttpMethod } from '@leyyo/common-http';
import {
  BaseError,
  config,
  getFqn,
  provider,
  registry,
  stereotypes,
  type AnyClass,
} from '@leyyo/core';
import {
  errorReply,
  httpServer,
  HttpServerProvider,
  replyHeaders,
  RouteNotFoundError,
  type ControllerOptions,
  type HttpReply,
  type HttpRequest,
} from '@leyyo/server';
import { BulkConfig } from './config/bulk.config.ts';
import { BulkBodyInvalidError } from './errors/bulk-body-invalid.error.ts';
import { BulkTooLargeError } from './errors/bulk-too-large.error.ts';
import { NestedBulkError } from './errors/nested-bulk.error.ts';

/** The path of the bulk endpoint, below the context path. */
export const BULK_PATH = '/bulk';

/** The prefix of Leyyo's own endpoints below the context path (docs, hooks, CQRS, ...). */
const RESERVED_PREFIX = '/leyyo';

/** The FQN of the `@Controller` decorator of `@leyyo/server`. */
const CONTROLLER_FQN = 'leyyo.http.Controller';

/** The FQN prefix of Leyyo's own classes; a controller in it is internal. */
const LEYYO_FQN = 'leyyo.';

const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Headers of the bulk request that describe its own body or connection; entries don't inherit them. */
const NOT_INHERITED = new Set([
  'content-length',
  'content-type',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'expect',
  'host',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/**
 * Runs the entries of a bulk request through the routes of the HTTP server, at most
 * `BULK_CONCURRENCY` at a time; each entry is a request of its own with the bulk request's
 * headers under its own, and fails alone.
 */
export interface BulkRunner {
  /**
   * The results by the keys of the entries.
   * @throws {BulkBodyInvalidError} when the body is not entries by key.
   * @throws {BulkTooLargeError} when there are more than `BULK_MAX_ENTRIES` entries.
   */
  run(request: HttpRequest): Promise<BulkResponseBody>;
}

class BulkRunnerImpl implements BulkRunner {
  async run(request: HttpRequest): Promise<BulkResponseBody> {
    const { maxEntries, concurrency } = config.get(BulkConfig);
    const entries = Object.entries(this._read(request.body, maxEntries));
    const results = new Map<string, BulkResult>();
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let item = entries[next]; item !== undefined; item = entries[next]) {
        next += 1;
        results.set(item[0], await this._runOne(request, item[1]));
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));
    // Keys in the order of the request, whatever order the entries finished in.
    const answer: BulkResponseBody = {};
    for (const [key] of entries) {
      const result = results.get(key);
      if (result !== undefined) {
        answer[key] = result;
      }
    }
    return answer;
  }

  private _read(body: unknown, maxEntries: number): BulkRequestBody {
    if (!isRecord(body)) {
      throw new BulkBodyInvalidError({ field: 'body' });
    }
    const count = Object.keys(body).length;
    if (count > maxEntries) {
      throw new BulkTooLargeError({ entries: count, maxEntries });
    }
    for (const [key, entry] of Object.entries(body)) {
      const field = this._invalidField(entry);
      if (field !== undefined) {
        throw new BulkBodyInvalidError({ key, field });
      }
    }
    return body as BulkRequestBody;
  }

  /** The first field of an entry that is not valid, or `undefined`. */
  private _invalidField(entry: unknown): string | undefined {
    if (!isRecord(entry)) {
      return 'entry';
    }
    if (
      typeof entry['method'] !== 'string' ||
      !(METHODS as readonly string[]).includes(entry['method'])
    ) {
      return 'method';
    }
    const path = entry['path'];
    if (typeof path !== 'string' || !path.startsWith('/') || path.includes('?')) {
      return 'path';
    }
    const query = entry['query'];
    if (
      query !== undefined &&
      !(
        isRecord(query) &&
        Object.values(query).every(
          (values) =>
            Array.isArray(values) &&
            values.every((v) => typeof v === 'string' || typeof v === 'number'),
        )
      )
    ) {
      return 'query';
    }
    const headers = entry['headers'];
    if (
      headers !== undefined &&
      !(isRecord(headers) && Object.values(headers).every((v) => typeof v === 'string'))
    ) {
      return 'headers';
    }
    return undefined;
  }

  private async _runOne(bulk: HttpRequest, entry: BulkEntry): Promise<BulkResult> {
    // A bulk never runs another bulk (and through it a third, ...).
    if (this._isBulkPath(entry.path)) {
      return this._result(errorReply(new NestedBulkError({ path: entry.path })));
    }
    // Leyyo's own endpoints (probes, info, metrics, docs, ...) are never reached through a bulk;
    // the entry is answered as if there were no such route.
    if (this._isInternalPath(entry.path)) {
      return this._result(
        errorReply(new RouteNotFoundError({ method: entry.method, path: entry.path })),
      );
    }
    const contextPath = provider.find(HttpServerProvider)?.contextPath ?? '';
    try {
      return this._result(
        await httpServer.dispatch({
          method: entry.method,
          path: `${contextPath}${entry.path}`,
          query: this._query(entry),
          headers: this._headers(bulk, entry),
          body: entry.body,
          files: {},
          ...(bulk.ip === undefined ? {} : { ip: bulk.ip }),
        }),
      );
    } catch (e) {
      return this._result(errorReply(BaseError.cast(e)));
    }
  }

  private _isBulkPath(path: string): boolean {
    const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
    return trimmed.toLowerCase() === BULK_PATH;
  }

  /**
   * Whether the path (below the context path) is one of Leyyo's own: under `/leyyo/`, or under the
   * base path of a controller whose FQN starts with `leyyo.` (`/infra/...` of `@leyyo/app-infra`,
   * wherever its config puts it). Compared without case, repeated or trailing slashes, so a
   * spelling the router may still match never slips through.
   */
  private _isInternalPath(path: string): boolean {
    const below = this._normalize(path);
    return [RESERVED_PREFIX, ...this._leyyoBasePaths()].some(
      (base) => below === base || below.startsWith(`${base}/`),
    );
  }

  /** The base paths of Leyyo's own controllers, normalized; a controller at the root is skipped. */
  private _leyyoBasePaths(): string[] {
    const bases: string[] = [];
    for (const { target } of stereotypes.list('controller')) {
      if (typeof target !== 'function') {
        continue;
      }
      const cls = target as AnyClass;
      if (getFqn(cls)?.startsWith(LEYYO_FQN) !== true) {
        continue;
      }
      const host = registry
        .decoratorsOf(cls)
        .find((d) => d.def.fqn === CONTROLLER_FQN && d.member === undefined);
      const given = (host?.options as ControllerOptions | undefined)?.path ?? '';
      const read = typeof given === 'function' ? given() : given;
      const base = this._normalize(read.startsWith('/') ? read : `/${read}`);
      if (base !== '/') {
        bases.push(base);
      }
    }
    return bases;
  }

  /** The path in lower case, repeated slashes joined and a trailing slash removed. */
  private _normalize(path: string): string {
    const joined = path.replaceAll(/\/{2,}/g, '/').toLowerCase();
    return joined.length > 1 && joined.endsWith('/') ? joined.slice(0, -1) : joined;
  }

  /**
   * The headers of an entry: the bulk request's, then the entry's own over them, except those
   * that describe the body or the connection and those an entry may never set
   * (`entryDeniedHeaders`), which keep the bulk request's values.
   */
  private _headers(bulk: HttpRequest, entry: BulkEntry): Record<string, string> {
    const denied = new Set(
      config.get(BulkConfig).entryDeniedHeaders.map((h) => h.trim().toLowerCase()),
    );
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(bulk.headers)) {
      if (!NOT_INHERITED.has(name)) {
        headers[name] = value;
      }
    }
    for (const [name, value] of Object.entries(entry.headers ?? {})) {
      const lower = name.toLowerCase();
      if (!NOT_INHERITED.has(lower) && !denied.has(lower)) {
        headers[lower] = value;
      }
    }
    return headers;
  }

  private _query(entry: BulkEntry): Record<string, string | string[]> {
    return Object.fromEntries(
      Object.entries(entry.query ?? {}).map(([name, values]) => {
        const texts = values.map(String);
        return [name, texts.length === 1 ? (texts[0] ?? '') : texts];
      }),
    );
  }

  private _result(reply: HttpReply): BulkResult {
    const headers = replyHeaders(reply);
    if (reply.contentType !== undefined) {
      headers['Content-Type'] = reply.contentType;
    }
    return {
      status: reply.status,
      statusMessage: STATUS_CODES[reply.status] ?? '',
      headers,
      body: reply.body ?? null,
    };
  }
}

/** Runs bulk requests. */
export const bulkRunner: BulkRunner = new BulkRunnerImpl();
