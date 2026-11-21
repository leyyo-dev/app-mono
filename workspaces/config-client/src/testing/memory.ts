import type { ConfigServerValues } from '@leyyo/app-types';
import type { MemoryHttpClientHandler } from '@leyyo/http/testing';

/**
 * A config server in memory, for tests: the values per service and environment, answered to
 * `GET /services/{service}/values?environment=...` through `MemoryHttpClientProvider` of
 * `@leyyo/http/testing` (`.handle(server.handler)`); `isDown` answers 503.
 */
export class ConfigServerMemory {
  /** Answers 503 while it is `true`, as a server that cannot be reached. */
  isDown = false;
  /** The requests it answered, as `service/environment`. */
  readonly asked: string[] = [];
  private readonly _values = new Map<string, ConfigServerValues>();

  /** The answer of `MemoryHttpClientProvider` to every request. */
  readonly handler: MemoryHttpClientHandler = (request) => {
    const url = new URL(request.url);
    const match = /\/services\/([^/]+)\/values$/.exec(url.pathname);
    const environment = url.searchParams.get('environment') ?? '';
    if (this.isDown) {
      return { status: 503, headers: {}, body: new Uint8Array() };
    }
    if (request.method !== 'GET' || match?.[1] === undefined) {
      return { status: 404, headers: {}, body: new Uint8Array() };
    }
    const service = decodeURIComponent(match[1]);
    this.asked.push(`${service}/${environment}`);
    const values = this._values.get(`${service}/${environment}`) ?? { version: 0 };
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify(values)),
    };
  };

  /** Sets the values of a service in an environment. */
  set(service: string, environment: string, values: ConfigServerValues): this {
    this._values.set(`${service}/${environment}`, values);
    return this;
  }
}
