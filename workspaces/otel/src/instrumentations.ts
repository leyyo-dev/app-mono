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
          '@opentelemetry/instrumentation-fs': { enabled: false },
          '@opentelemetry/instrumentation-dns': { enabled: false },
          '@opentelemetry/instrumentation-net': { enabled: false },
        }),
      ],
    });
  }
}

/** The instrumentations of the libraries: `otelInstrumentations.register()`. */
export const otelInstrumentations: OtelInstrumentations = new OtelInstrumentationsImpl();
