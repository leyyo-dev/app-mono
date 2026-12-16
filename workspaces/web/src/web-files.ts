import { CommonConfig, config, packageAssets, provider, systemInfo, testResets } from '@leyyo/core';
import { joinPath } from '@leyyo/common-http';
import { httpServer, HttpServerProvider } from '@leyyo/server';
import { WebConfig } from './config/web.config.ts';

/** A file at the root of the host, as it is answered. */
export interface WebFile {
  /** The path at the root of the host: `/robots.txt`. */
  readonly path: string;
  /** Its media type. */
  readonly contentType: string;
  /** Text, or bytes (a file of the assets). */
  readonly body: string | Uint8Array;
  /** A strong entity tag of the body, quoted: `"2692-1f3a9c0b"`. */
  readonly etag: string;
  /** `app` for a file of the application's `assets/web/`, `default` for the package's own. */
  readonly origin: 'app' | 'default';
}

/**
 * The files a host is asked for at its root: `/favicon.ico`, `/robots.txt`, `/llms.txt`,
 * `/llms-full.txt`, `/.well-known/security.txt` and `/.well-known/api-catalog`. A file of the
 * application with the same name in its `assets/web/` (`src/assets/web/robots.txt`,
 * `src/assets/web/.well-known/security.txt`) wins over the default.
 */
export interface WebFiles {
  /**
   * The paths that have a file: every path, except `/llms-full.txt` without `WEB_LLMS_FULL` and
   * `/.well-known/security.txt` without `WEB_SECURITY_CONTACT`, unless the application ships them.
   */
  paths(): readonly string[];
  /**
   * The file of a path; `undefined` for a path that has none (`paths`). The API documents named
   * by `llms.txt` and the API catalog are the ones served at the time of the first read.
   */
  read(path: string): WebFile | undefined;
  /** Forgets the files read so far. Only for tests. */
  $testReset(): void;
}

/** The parts of an API document (an `api-doc` provider of leyyo/doc-mono) this package reads. */
interface ApiDocLike {
  readonly label: string;
  readonly tech: string;
  readonly path?: unknown;
  readonly title?: unknown;
  readonly version?: unknown;
  readonly mediaType?: unknown;
  readonly document?: unknown;
  /** The pages that show the document to people (Swagger UI), full paths. */
  readonly pages?: unknown;
}

/** An API document served by the HTTP server. */
interface ServedDoc {
  readonly label: string;
  /** The full path of the document, context path included. */
  readonly href: string;
  readonly title: string | undefined;
  readonly version: string | undefined;
  readonly mediaType: string;
  /** The pages that show it to people and that the server serves (doc-150). */
  readonly pages: readonly string[];
  /** The document as JSON text. */
  text(): string;
}

/** How a path is made when the application has no file of its own. */
type DefaultKind = 'favicon' | 'robots' | 'llms' | 'llms-full' | 'security' | 'api-catalog';

const TEXT = 'text/plain; charset=utf-8';
const MARKDOWN = 'text/markdown; charset=utf-8';
const LINKSET = 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"';

/** The files by path, with their media type and their default. */
const FILES: readonly { path: string; contentType: string; kind: DefaultKind }[] = [
  { path: '/favicon.ico', contentType: 'image/x-icon', kind: 'favicon' },
  { path: '/robots.txt', contentType: TEXT, kind: 'robots' },
  { path: '/llms.txt', contentType: MARKDOWN, kind: 'llms' },
  { path: '/llms-full.txt', contentType: MARKDOWN, kind: 'llms-full' },
  { path: '/.well-known/security.txt', contentType: TEXT, kind: 'security' },
  { path: '/.well-known/api-catalog', contentType: LINKSET, kind: 'api-catalog' },
];

/**
 * An API is not indexed (RFC 9309).
 * @see RFC 9309 2.2.2
 */
const ROBOTS = 'User-agent: *\nDisallow: /\n';

const PACKAGE = '@leyyo/app-web';
const DAY_MS = 86_400_000;

class WebFilesImpl implements WebFiles {
  /** The files read so far, by path; security.txt is never kept, its `Expires` moves daily. */
  private readonly _read = new Map<string, WebFile>();

  paths(): readonly string[] {
    const settings = this._config();
    return FILES.filter((f) => {
      if (this._appBytes(f.path) !== undefined) {
        return true;
      }
      if (f.kind === 'llms-full') {
        return settings.llmsFull;
      }
      return f.kind !== 'security' || this._contacts(settings).length > 0;
    }).map((f) => f.path);
  }

  read(path: string): WebFile | undefined {
    const kept = this._read.get(path);
    if (kept !== undefined) {
      return kept;
    }
    const def = FILES.find((f) => f.path === path);
    if (def === undefined) {
      return undefined;
    }
    const own = this._appBytes(path);
    const body = own ?? this._default(def.kind);
    if (body === undefined) {
      return undefined;
    }
    const file: WebFile = {
      path,
      contentType: def.contentType,
      body,
      etag: this._etag(body),
      origin: own === undefined ? 'default' : 'app',
    };
    if (own !== undefined || def.kind !== 'security') {
      this._read.set(path, file);
    }
    return file;
  }

  $testReset(): void {
    this._read.clear();
  }

  private _config(): WebConfig {
    return config.isLoaded ? config.get(WebConfig) : new WebConfig();
  }

  /** The bytes of a file of the application's `assets/web/` at `path`. */
  private _appBytes(path: string): Uint8Array | undefined {
    return this._bytesOf('app', path);
  }

  private _bytesOf(origin: string, path: string): Uint8Array | undefined {
    const folder = packageAssets.folders().find((f) => f.origin === origin);
    if (folder === undefined) {
      return undefined;
    }
    const source = packageAssets.source;
    return source.readBytes(source.join(folder.dir, 'web', ...path.split('/').filter(Boolean)));
  }

  private _default(kind: DefaultKind): string | Uint8Array | undefined {
    switch (kind) {
      case 'favicon':
        return this._bytesOf(PACKAGE, '/favicon.ico');
      case 'robots':
        return ROBOTS;
      case 'llms':
        return this._llms(false);
      case 'llms-full':
        return this._config().llmsFull ? this._llms(true) : undefined;
      case 'security':
        return this._security();
      case 'api-catalog':
        return this._apiCatalog();
    }
  }

  /**
   * The llms.txt of the service (llmstxt.org): its name, text, version and API documents.
   * @see llms.txt (llmstxt.org)
   */
  private _llms(isFull: boolean): string {
    const name = systemInfo.serviceName ?? systemInfo.name ?? 'service';
    const title = config.isLoaded ? config.get(CommonConfig).title : undefined;
    const description = title ?? systemInfo.description;
    const lines = [`# ${name}`, ''];
    if (description !== undefined && description !== '') {
      lines.push(`> ${description.replaceAll('\n', ' ')}`, '');
    }
    if (systemInfo.version !== undefined) {
      lines.push(`Version: ${systemInfo.version}`, '');
    }
    const docs = this._docs();
    if (docs.length > 0) {
      lines.push('## API documents', '');
      for (const doc of docs) {
        const about = [doc.title, doc.version].filter((v) => v !== undefined).join(' ');
        const pages = doc.pages.map((p) => `[page](${p})`).join(', ');
        lines.push(
          `- [${doc.label}](${doc.href})${about === '' ? '' : `: ${about}`}${pages === '' ? '' : ` (${pages})`}`,
        );
      }
      lines.push('');
      if (isFull) {
        for (const doc of docs) {
          lines.push(`## ${doc.label}`, '', '```json', doc.text(), '```', '');
        }
      }
    }
    return lines.join('\n');
  }

  /** The security.txt of RFC 9116: `Contact`, `Expires` and the optional `Policy`. */
  private _security(): string | undefined {
    const settings = this._config();
    const contacts = this._contacts(settings);
    if (contacts.length === 0) {
      return undefined;
    }
    // From the start of today (UTC), so the file and its entity tag change once a day.
    const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const expires = new Date(today + settings.securityExpiresDays * DAY_MS).toISOString();
    const lines = contacts.map((c) => `Contact: ${c}`);
    lines.push(`Expires: ${expires}`);
    if (settings.securityPolicy !== undefined && settings.securityPolicy !== '') {
      lines.push(`Policy: ${settings.securityPolicy}`);
    }
    return `${lines.join('\n')}\n`;
  }

  /** The contacts of `WEB_SECURITY_CONTACT` as URIs; a bare e-mail address gets `mailto:`. */
  private _contacts(settings: WebConfig): string[] {
    return (settings.securityContact ?? '')
      .split(',')
      .map((c) => c.trim())
      .filter((c) => c !== '')
      .map((c) => (c.includes('@') && !c.includes(':') ? `mailto:${c}` : c));
  }

  /**
   * The API catalog of RFC 9727, a linkset (RFC 9264): the API of the service as an `item`, its
   * served documents as `service-desc` and the pages that show them to people (Swagger UI, the
   * AsyncAPI viewer) as `service-doc`. The links are paths of this host.
   * @see RFC 9727
   * @see RFC 9264
   */
  private _apiCatalog(): string {
    const base = provider.find(HttpServerProvider)?.contextPath ?? '';
    const api = base === '' ? '/' : base;
    const linkset: Record<string, unknown>[] = [
      { anchor: '/.well-known/api-catalog', item: [{ href: api }] },
    ];
    const docs = this._docs();
    if (docs.length > 0) {
      const pages = [...new Set(docs.flatMap((d) => d.pages))];
      linkset.push({
        anchor: api,
        'service-desc': docs.map((d) => ({ href: d.href, type: d.mediaType })),
        ...(pages.length === 0
          ? {}
          : { 'service-doc': pages.map((href) => ({ href, type: 'text/html' })) }),
      });
    }
    return JSON.stringify({ linkset });
  }

  /**
   * The API documents (providers of the `api-doc` area) that the HTTP server serves: a document
   * that is only built, or not served in this environment (`API_DOC_IS_SERVED`), is never named,
   * so these files tell no more than the server shows.
   */
  private _docs(): ServedDoc[] {
    const base = provider.find(HttpServerProvider)?.contextPath ?? '';
    const routes = new Set(httpServer.routes.filter((r) => r.method === 'GET').map((r) => r.path));
    const docs: ServedDoc[] = [];
    for (const p of provider.list()) {
      if (p.area !== 'api-doc') {
        continue;
      }
      const doc = p as unknown as ApiDocLike;
      if (typeof doc.path !== 'string') {
        continue;
      }
      const href = joinPath(base, doc.path);
      if (!routes.has(href)) {
        continue;
      }
      const build = doc.document;
      docs.push({
        label: doc.label,
        href,
        title: typeof doc.title === 'string' ? doc.title : undefined,
        version: typeof doc.version === 'string' ? doc.version : undefined,
        mediaType: typeof doc.mediaType === 'string' ? doc.mediaType : 'application/json',
        // A page is named only when the server serves it, as the document itself.
        pages: (Array.isArray(doc.pages) ? (doc.pages as unknown[]) : []).filter(
          (p): p is string => typeof p === 'string' && routes.has(p),
        ),
        text: () => (typeof build === 'function' ? JSON.stringify(build.call(doc), null, 2) : ''),
      });
    }
    return docs;
  }

  /** A strong entity tag: the length and the FNV-1a hash of the bytes. */
  private _etag(body: string | Uint8Array): string {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    let hash = 0x811c9dc5;
    for (const byte of bytes) {
      hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
    }
    return `"${bytes.length.toString(16)}-${hash.toString(16).padStart(8, '0')}"`;
  }
}

/** The files at the root of the host. */
export const webFiles: WebFiles = new WebFilesImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.web.web-files', () => {
  webFiles.$testReset();
});
