import { STATUS_CODES } from 'node:http';
import type { BulkEntry, BulkRequestBody, BulkResponseBody, BulkResult } from '@leyyo/app-types';
import { virtualCallHeaders, type HttpMethod } from '@leyyo/common-http';
import {
  asl,
  BaseError,
  config,
  correlation,
  DeveloperError,
  developerWarnings,
  getFqn,
  lifecycleExtensions,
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
  StreamBufferTooLargeError,
  type ControllerOptions,
  type HttpReply,
  type HttpRequest,
} from '@leyyo/server';
import { BulkConfig } from './config/bulk.config.ts';
import { BulkBodyInvalidError } from './errors/bulk-body-invalid.error.ts';
import { BulkTooLargeError } from './errors/bulk-too-large.error.ts';
import { BulkHeaderNotAllowedError } from './errors/bulk-header-not-allowed.error.ts';
import { BulkHeadersTooLargeError } from './errors/bulk-headers-too-large.error.ts';
import { BulkResultTooLargeError } from './errors/bulk-result-too-large.error.ts';
import { BulkTimeoutError } from './errors/bulk-timeout.error.ts';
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

/**
 * Refuses a `BULK_ENTRY_HEADERS` that lists a header no entry may set; run at start.
 * @throws {DeveloperError} `leyyo.bulk.header-not-allowable`.
 */
function checkEntryHeaders(): void {
  const { entryHeaders, entryDeniedHeaders } = config.get(BulkConfig);
  // The headers no entry may set are those of every virtual call (`@leyyo/common-http`).
  const refused = virtualCallHeaders.refused(entryHeaders, entryDeniedHeaders);
  if (refused.length > 0) {
    throw new DeveloperError(
      'leyyo.bulk.header-not-allowable',
      `BULK_ENTRY_HEADERS lists headers no bulk entry may set: ${refused.join(', ')}`,
      {
        headers: refused,
        hint: 'An entry runs as the caller of the bulk request: who the caller is, where the call comes from and what it carries across services come from the bulk request, never from an entry.',
        fix: `Remove ${refused.join(', ')} from BULK_ENTRY_HEADERS; the entries get the bulk request's values of them.`,
      },
    );
  }
}

// At start: a list of entry headers that would let an entry change its caller stops the start.
lifecycleExtensions.add({
  name: 'leyyo.bulk.BulkConfig',
  attach: () => {
    if (config.isLoaded) {
      checkEntryHeaders();
    }
    return () => undefined;
  },
});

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
    const { maxEntries, concurrency, timeoutMs, maxResponseBytes } = config.get(BulkConfig);
    const entries = Object.entries(this._read(request.body, maxEntries));
    this._warnSingle(entries);
    const results = new Map<string, BulkResult>();
    const deadline = Date.now() + timeoutMs;
    let bytes = 0;
    let isFull = false;
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let item = entries[next]; item !== undefined; item = entries[next]) {
        next += 1;
        // Past the time or the size of the answer, the entries left are answered, not run.
        if (isFull) {
          results.set(
            item[0],
            this._error(new BulkResultTooLargeError({ maxBytes: maxResponseBytes })),
          );
          continue;
        }
        const left = deadline - Date.now();
        if (left <= 0) {
          results.set(item[0], this._error(new BulkTimeoutError({ timeoutMs })));
          continue;
        }
        // The bytes left are passed on, so a streamed answer is refused while it is read.
        const leftBytes = Math.max(0, maxResponseBytes - bytes);
        let result = await this._within(this._runOne(request, item[1], leftBytes), left, timeoutMs);
        const size = Buffer.byteLength(JSON.stringify(result.body ?? null));
        if (this._isTooLarge(result) || bytes + size > maxResponseBytes) {
          isFull = true;
          result = this._error(new BulkResultTooLargeError({ maxBytes: maxResponseBytes }));
        } else {
          bytes += size;
        }
        results.set(item[0], result);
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

  /**
   * Warns once (per process) of a bulk request with one entry: it costs a bulk round (two calls
   * of the limits, the JSON of the results) for nothing the entry's own route would not give.
   * The request is answered as usual.
   */
  private _warnSingle(entries: readonly [string, BulkEntry][]): void {
    const [only] = entries;
    if (only === undefined || entries.length > 1) {
      return;
    }
    developerWarnings.warn(
      'leyyo.bulk.single.entry',
      'A bulk request with a single entry; call its route directly',
      {
        method: only[1].method,
        path: only[1].path,
        hint: 'A bulk request is for several calls in one round trip; with one entry it only adds the bulk round (one more call of the limits, the results wrapped in JSON).',
        fix: 'Send the request to its route directly, and use the bulk endpoint when there are at least two.',
      },
    );
  }

  /**
   * The result of an entry, or a 504 when the bulk request runs out of time first; the entry's
   * call goes on in the background, its answer is dropped.
   */
  private async _within(
    run: Promise<BulkResult>,
    leftMs: number,
    timeoutMs: number,
  ): Promise<BulkResult> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<BulkResult>((resolve) => {
      timer = setTimeout(() => {
        resolve(this._error(new BulkTimeoutError({ timeoutMs })));
      }, leftMs);
    });
    try {
      return await Promise.race([run, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The result of an entry answered with an error of the bulk itself. */
  private _error(error: BaseError): BulkResult {
    return this._result(errorReply(error));
  }

  /** Whether the entry's stream was stopped at the bytes left (`StreamBufferTooLargeError`). */
  private _isTooLarge(result: BulkResult): boolean {
    const body = result.body;
    return (
      typeof body === 'object' &&
      body !== null &&
      (body as { readonly name?: unknown }).name === getFqn(StreamBufferTooLargeError)
    );
  }

  private async _runOne(
    bulk: HttpRequest,
    entry: BulkEntry,
    maxBytes: number,
  ): Promise<BulkResult> {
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
    const refused = this._refusedHeaders(entry);
    if (refused !== undefined) {
      return this._error(refused);
    }
    const contextPath = provider.find(HttpServerProvider)?.contextPath ?? '';
    try {
      return this._result(
        await httpServer.dispatch(
          {
            method: entry.method,
            path: `${contextPath}${entry.path}`,
            query: this._query(entry),
            headers: this._headers(bulk, entry),
            body: entry.body,
            files: {},
            ...(bulk.ip === undefined ? {} : { ip: bulk.ip }),
            // The address every trust decision reads (`@CallerIp`, the rate limits by ip): an
            // entry comes from the same socket as its bulk request.
            ...(bulk.peer === undefined ? {} : { peer: bulk.peer }),
          },
          { maxBytes },
        ),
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
   * Why an entry's own headers are refused: more or bigger than `BULK_ENTRY_MAX_HEADERS` /
   * `BULK_ENTRY_MAX_HEADER_BYTES` (431), or one that `BULK_ENTRY_HEADERS` does not list or no
   * entry may set (400); `undefined` when they are fine.
   */
  private _refusedHeaders(entry: BulkEntry): BaseError | undefined {
    const { entryHeaders, entryDeniedHeaders, entryMaxHeaders, entryMaxHeaderBytes } =
      config.get(BulkConfig);
    const refusal = virtualCallHeaders.check(entry.headers ?? {}, {
      allowed: entryHeaders,
      denied: entryDeniedHeaders,
      maxHeaders: entryMaxHeaders,
      maxHeaderBytes: entryMaxHeaderBytes,
    });
    if (refusal === undefined) {
      return undefined;
    }
    if ('tooLarge' in refusal) {
      return new BulkHeadersTooLargeError({ ...refusal.tooLarge });
    }
    return new BulkHeaderNotAllowedError({ header: refusal.notAllowed });
  }

  /**
   * The headers of an entry: the bulk request's (but those that describe its body or connection,
   * and its cookies as `BULK_INHERITED_COOKIES` says), then the entry's own allowed ones over them.
   */
  private _headers(bulk: HttpRequest, entry: BulkEntry): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(bulk.headers)) {
      if (NOT_INHERITED.has(name)) {
        continue;
      }
      if (name === 'cookie') {
        const cookie = this._cookies(value);
        if (cookie !== '') {
          headers[name] = cookie;
        }
        continue;
      }
      headers[name] = value;
    }
    for (const [name, value] of Object.entries(entry.headers ?? {})) {
      headers[name.trim().toLowerCase()] = value;
    }
    // Every entry is part of the bulk call: it carries the call's correlation id, also one the
    // bulk call made itself because its request came without one.
    const header = correlation.header?.toLowerCase();
    if (header !== undefined && asl.correlationId !== undefined) {
      headers[header] = asl.correlationId;
    }
    return headers;
  }

  /** The cookies of the bulk request its entries get: all, or those `BULK_INHERITED_COOKIES` names. */
  private _cookies(header: string): string {
    return virtualCallHeaders.cookies(header, config.get(BulkConfig).inheritedCookies);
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
    // Only the result headers of a virtual call: a Set-Cookie of an entry never reaches the JSON
    // body.
    const headers = virtualCallHeaders.ofResult(replyHeaders(reply));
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
