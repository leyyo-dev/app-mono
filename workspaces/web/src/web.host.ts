import { config, Injectable, OnReady, provider } from '@leyyo/core';
import {
  httpServer,
  HttpServerHost,
  HttpServerProvider,
  type HttpReply,
  type HttpRequest,
} from '@leyyo/server';
import { WebConfig } from './config/web.config.ts';
import { webFiles, type WebFile } from './web-files.ts';

const API_CATALOG = '/.well-known/api-catalog';

/**
 * Serves the files of `webFiles` at the root of the host, outside the context path of the HTTP
 * server (`/robots.txt`, not `/{basic-name}/robots.txt`): their standards fix the paths (RFC 9309,
 * RFC 8615, llmstxt.org). They need no authentication: the routes run none of the application's
 * middleware. Every answer is public and cached (`WEB_MAX_AGE_SECONDS`) and has an `ETag`; a
 * request whose `If-None-Match` names it gets 304. `HEAD` is answered by the same routes, without
 * the body; the API catalog also carries `Link: </.well-known/api-catalog>; rel="api-catalog"`
 * (RFC 9727). Behind the path of a gateway a crawler never reads them; they count where the
 * service is the root of its own host.
 * @see RFC 9309 2.3
 * @see RFC 9727
 * @see llms.txt (llmstxt.org)
 */
@Injectable()
export class WebHost {
  /**
   * Adds the routes when the application gets ready, after the bootstrap hooks attached the HTTP
   * server and before `HttpServerHost` listens. Nothing without an HTTP server.
   */
  @OnReady({ before: [HttpServerHost] })
  serve(): void {
    if (provider.find(HttpServerProvider) === undefined) {
      return;
    }
    for (const path of webFiles.paths()) {
      httpServer.addRoute({
        method: 'GET',
        path,
        owner: WebHost,
        acceptsUploads: false,
        handle: (request) => Promise.resolve(this._answer(path, request)),
      });
    }
  }

  private _answer(path: string, request: HttpRequest): HttpReply {
    const file = webFiles.read(path);
    if (file === undefined) {
      // The application's file was removed after the start.
      return { status: 404, headers: { 'Cache-Control': 'no-store' }, body: undefined };
    }
    const headers = this._headers(file);
    if (this._isFresh(request.headers['if-none-match'], file.etag)) {
      return { status: 304, headers, body: undefined };
    }
    return { status: 200, headers, body: file.body, contentType: file.contentType };
  }

  private _headers(file: WebFile): Record<string, string> {
    const maxAge = config.isLoaded
      ? config.get(WebConfig).maxAgeSeconds
      : new WebConfig().maxAgeSeconds;
    const headers: Record<string, string> = {
      'Cache-Control': `public, max-age=${String(maxAge)}`,
      ETag: file.etag,
    };
    if (file.path === API_CATALOG) {
      headers['Link'] = `<${API_CATALOG}>; rel="api-catalog"`;
    }
    return headers;
  }

  /** Whether `If-None-Match` names the tag (weakly, as RFC 9110 compares it for GET) or is `*`. */
  private _isFresh(header: string | undefined, etag: string): boolean {
    if (header === undefined) {
      return false;
    }
    return header
      .split(',')
      .map((t) => t.trim().replace(/^W\//, ''))
      .some((t) => t === '*' || t === etag);
  }
}
