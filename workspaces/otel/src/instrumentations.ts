import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { registerInstrumentations } from '@opentelemetry/instrumentation';

/** The instrumentations of the libraries (HTTP, databases, brokers...), registered once. */
export interface OtelInstrumentations {
  /** Whether they are registered. */
  readonly isRegistered: boolean;
  /**
   * Registers the instrumentations of OpenTelemetry's `auto-instrumentations-node`, except the
   * noisy ones (`fs`, `dns`, `net`); later calls do nothing. Only libraries loaded after it are
   * instrumented, so `@leyyo/app-otel/register` does it before the application loads.
   */
  register(): void;
  /**
   * Whether the headers of an outgoing request carry a trace context already (`traceparent`):
   * the HTTP client of Leyyo wrote it for its own span, so the instrumentations of `node:http`
   * and undici leave that request alone instead of adding a second value (nvl-t800). Takes the
   * header forms of both: an object, undici's `name: value\r\n` string and its flat list.
   */
  carriesTraceContext(headers: unknown): boolean;
}

class OtelInstrumentationsImpl implements OtelInstrumentations {
  private _isRegistered = false;

  get isRegistered(): boolean {
    return this._isRegistered;
  }

  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    registerInstrumentations({
      instrumentations: [
        getNodeAutoInstrumentations({
          // A request whose trace context Leyyo's client wrote is traced by that client already.
          '@opentelemetry/instrumentation-http': {
            ignoreOutgoingRequestHook: (options) => this.carriesTraceContext(options.headers),
          },
          '@opentelemetry/instrumentation-undici': {
            ignoreRequestHook: (request) => this.carriesTraceContext(request.headers),
          },
          '@opentelemetry/instrumentation-fs': { enabled: false },
          '@opentelemetry/instrumentation-dns': { enabled: false },
          '@opentelemetry/instrumentation-net': { enabled: false },
        }),
      ],
    });
  }

  carriesTraceContext(headers: unknown): boolean {
    if (typeof headers === 'string') {
      return /(^|\r\n)traceparent:/i.test(headers);
    }
    if (Array.isArray(headers)) {
      // A flat list of names and values: every name sits at an even index.
      return headers.some(
        (h, index) => index % 2 === 0 && String(h).toLowerCase() === 'traceparent',
      );
    }
    if (typeof headers === 'object' && headers !== null) {
      return Object.keys(headers).some((k) => k.toLowerCase() === 'traceparent');
    }
    return false;
  }
}

/** The instrumentations of the libraries: `otelInstrumentations.register()`. */
export const otelInstrumentations: OtelInstrumentations = new OtelInstrumentationsImpl();
