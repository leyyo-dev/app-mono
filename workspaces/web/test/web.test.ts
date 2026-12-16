import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, packageAssets, Provider, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { httpServer, HttpServerHost, MemoryHttpProvider } from '@leyyo/server';
import { webFiles, WebHost } from '@leyyo/app-web';

/** Stands in for an API document of leyyo/doc-mono (its `api-doc` area). */
abstract class TestDocProvider extends Provider<undefined> {
  readonly area = 'api-doc';
}

class TestOpenApi extends TestDocProvider {
  readonly native = undefined;
  readonly title = 'orders';
  readonly version = '1.2.3';
  readonly mediaType = 'application/json';
  // The viewer serves the first page only.
  readonly pages = ['/orders-api/infra/openapi', '/orders-api/infra/elsewhere'];

  constructor(
    name: string,
    readonly path: string,
  ) {
    super('openapi', name);
  }

  document(): Readonly<Record<string, unknown>> {
    return { openapi: '3.1.1', info: { title: this.title } };
  }
}

const favicon = new Uint8Array(
  readFileSync(new URL('../src/assets/web/favicon.ico', import.meta.url)),
);

describe('the files at the root of the host', () => {
  let root = '';
  let appDir = '';
  let memory: MemoryHttpProvider;
  const get = (path: string, headers?: Record<string, string>) =>
    memory.inject({ method: 'GET', path, ...(headers ? { headers } : {}) });

  /** Starts a server below `orders-api` with the WebHost, a served and an unserved document. */
  async function start(values: Record<string, unknown>): Promise<() => Promise<void>> {
    config.load({ sources: [testTool.source(values)] });
    memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    provider.$leyyo.attach(new TestOpenApi('openapi', '/infra/openapi.json'));
    provider.$leyyo.attach(new TestOpenApi('hidden', '/infra/hidden.json'));
    // Only the first document is served, as leyyo/doc-mono adds its route.
    for (const path of ['/orders-api/infra/openapi.json', '/orders-api/infra/openapi']) {
      httpServer.addRoute({
        method: 'GET',
        path,
        handle: () => Promise.resolve({ status: 200, headers: {}, body: {} }),
      });
    }
    const lifecycle = testTool.lifecycle([WebHost, HttpServerHost]);
    await lifecycle.start();
    return async () => {
      await lifecycle.stop();
    };
  }

  beforeAll(() => {
    if (!provider.areas().includes('api-doc')) {
      provider.defineArea({ area: 'api-doc', base: TestDocProvider, multiple: true });
    }
    appDir = packageAssets.appDir;
    root = mkdtempSync(join(tmpdir(), 'leyyo-app-web-'));
    packageAssets.useAppDir(join(root, 'assets'));
  });

  afterEach(async () => {
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('http-server');
    provider.$testClear('api-doc');
    webFiles.$testReset();
    config.$testReset();
  });

  afterAll(() => {
    packageAssets.useAppDir(appDir);
    rmSync(root, { recursive: true, force: true });
  });

  test('[app-t169] the defaults sit at the root of the host, public and cached, and name only the documents served', async () => {
    const stop = await start({});
    try {
      const robots = await get('/robots.txt');
      assert.equal(robots.status, 200);
      assert.equal(robots.body, 'User-agent: *\nDisallow: /\n');
      assert.equal(robots.contentType, 'text/plain; charset=utf-8');
      assert.equal(robots.headers['Cache-Control'], 'public, max-age=300');
      const etag = robots.headers['ETag'];
      assert.equal(typeof etag, 'string');
      const again = await get('/robots.txt', { 'If-None-Match': `W/${String(etag)}` });
      assert.equal(again.status, 304);
      assert.equal(again.body, undefined);
      // Not below the context path: the standards fix the paths.
      assert.equal((await get('/orders-api/robots.txt')).status, 404);

      const icon = await get('/favicon.ico');
      assert.equal(icon.contentType, 'image/x-icon');
      testMatch.same(new Uint8Array(icon.body as Uint8Array), favicon);

      const llms = String((await get('/llms.txt')).body);
      assert.match(llms, /^# \S+/);
      // With the page that shows the document to people, when the server serves it (doc-150).
      assert.ok(
        llms.includes(
          '- [openapi](/orders-api/infra/openapi.json): orders 1.2.3 ([page](/orders-api/infra/openapi))\n',
        ),
        llms,
      );
      assert.ok(!llms.includes('hidden'), llms);

      const catalog = await get('/.well-known/api-catalog');
      assert.equal(
        catalog.contentType,
        'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
      );
      assert.equal(catalog.headers['Link'], '</.well-known/api-catalog>; rel="api-catalog"');
      testMatch.same(JSON.parse(String(catalog.body)), {
        linkset: [
          { anchor: '/.well-known/api-catalog', item: [{ href: '/orders-api' }] },
          {
            anchor: '/orders-api',
            'service-desc': [{ href: '/orders-api/infra/openapi.json', type: 'application/json' }],
            'service-doc': [{ href: '/orders-api/infra/openapi', type: 'text/html' }],
          },
        ],
      });

      // Off unless configured.
      assert.equal((await get('/.well-known/security.txt')).status, 404);
      assert.equal((await get('/llms-full.txt')).status, 404);
    } finally {
      await stop();
    }
  });

  test('[app-t186] the links are root-relative paths, so a forged Host header never reaches the files', async () => {
    const stop = await start({});
    try {
      const forged = { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example' };
      const llms = String((await get('/llms.txt', forged)).body);
      assert.ok(llms.includes('](/orders-api/infra/openapi.json)'), llms);
      const catalog = String((await get('/.well-known/api-catalog', forged)).body);
      assert.match(catalog, /"href":\s*"\/orders-api"/);
      for (const written of [llms, catalog]) {
        assert.equal(written.includes('evil.example'), false, written);
      }
    } finally {
      await stop();
    }
  });

  test("[app-t170] a contact turns security.txt on, WEB_LLMS_FULL the full llms.txt, and the application's own file wins", async () => {
    const web = join(root, 'assets', 'web');
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, 'robots.txt'), 'User-agent: *\nAllow: /\n');
    const stop = await start({
      WEB_SECURITY_CONTACT: 'security@example.com, https://example.com/report',
      WEB_SECURITY_POLICY: 'https://example.com/policy',
      WEB_LLMS_FULL: 'true',
      WEB_MAX_AGE_SECONDS: '60',
    });
    try {
      const robots = await get('/robots.txt');
      assert.equal(Buffer.from(robots.body as Uint8Array).toString(), 'User-agent: *\nAllow: /\n');
      assert.equal(robots.headers['Cache-Control'], 'public, max-age=60');

      const security = await get('/.well-known/security.txt');
      assert.equal(security.status, 200);
      const lines = String(security.body).trimEnd().split('\n');
      testMatch.same(lines.slice(0, 2), [
        'Contact: mailto:security@example.com',
        'Contact: https://example.com/report',
      ]);
      const expires = Date.parse((lines[2] ?? '').replace('Expires: ', ''));
      const days = (expires - Date.now()) / 86_400_000;
      assert.ok(days > 179 && days <= 180, String(lines[2]));
      assert.equal(lines[3], 'Policy: https://example.com/policy');

      const full = String((await get('/llms-full.txt')).body);
      assert.ok(full.includes('## openapi'), full);
      assert.ok(full.includes('"openapi": "3.1.1"'), full);
    } finally {
      await stop();
      rmSync(web, { recursive: true, force: true });
    }
  });
});
