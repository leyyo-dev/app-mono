import {
  connections,
  DeveloperError,
  ErrorDef,
  logger,
  ServiceUnavailableError,
  systemInfo,
} from '@leyyo/core';
import { configChanges, settingsChanges } from '@leyyo/app-config';
import type { ConfigServerValues } from '@leyyo/app-types';
import { httpClients } from '@leyyo/http';

/** The config server could not be reached; the service runs on the values below it. */
@ErrorDef({
  message: 'The config server cannot be reached',
  fqn: 'leyyo.config.ConfigServerUnavailableError',
})
export class ConfigServerUnavailableError extends ServiceUnavailableError {}

/** The area and the name of the connection to the config server, in `connections`. */
const AREA = 'config-server';
const NAME = 'main';

/** Options of `configServer.use(...)`. */
export interface ConfigServerOptions {
  /** The name of the HTTP client of the config server, attached by the application (`httpClients`). */
  readonly client: string;
  /** The environment whose values the service takes: `prod`, `staging`. */
  readonly environment: string;
  /** The service whose values it takes; `serviceName` of `systemInfo` by default. */
  readonly service?: string;
}

/**
 * The client of the config server (`docs/design.md` of leyyo/app-mono, section 1): at the start it
 * takes the values of the service in one call, `GET /services/{service}/values?environment=...`
 * (`ConfigServerValues` of `@leyyo/app-types`), through the HTTP client the application attached,
 * with its authorization. They are a layer of `configChanges` and `settingsChanges`, above the
 * mounted settings file. When the server cannot be reached the service starts on the layers below,
 * logs `config server down` once and tries again in the background (an optional connection of
 * `connections`); once it answers, its values are applied like a change while running. Later
 * changes come on the hub (`hubAreas.config` of `@leyyo/app-hub`).
 */
export interface ConfigServer {
  /** The version of the values the service took from the server; `undefined` before any. */
  readonly version: number | undefined;
  /**
   * Takes the values of the server at the start, before the application starts.
   * @throws {DeveloperError} `leyyo.config.server.invalid-options`.
   */
  use(options: ConfigServerOptions): void;
  /** Forgets the options and the loaded values. Only for tests. */
  $testReset(): void;
}

const log = logger.named('leyyo.config.ConfigServer');

class ConfigServerImpl implements ConfigServer {
  private _options: Required<ConfigServerOptions> | undefined;
  private _loading: Promise<ConfigServerValues | undefined> | undefined;
  private _version: number | undefined;

  get version(): number | undefined {
    return this._version;
  }

  use(options: ConfigServerOptions): void {
    const service = options.service ?? systemInfo.serviceName;
    if (
      options.client.trim() === '' ||
      options.environment.trim() === '' ||
      service === undefined
    ) {
      throw new DeveloperError(
        'leyyo.config.server.invalid-options',
        'The config server is reached by an HTTP client, for an environment and a service',
        {
          client: options.client,
          environment: options.environment,
          service,
          hint: 'The values of a service are kept per environment; the service is the name of its package.json unless given.',
          fix: "configServer.use({ client: 'config-server', environment: 'prod' }), with an HTTP client of that name attached.",
        },
      );
    }
    const first = this._options === undefined;
    this._options = { client: options.client, environment: options.environment, service };
    if (first) {
      configChanges.useRemote({
        name: AREA,
        load: async () => (await this._load())?.config ?? {},
      });
      settingsChanges.useRemote({
        name: AREA,
        load: async () => (await this._load())?.settings ?? {},
      });
    }
  }

  $testReset(): void {
    this._options = undefined;
    this._loading = undefined;
    this._version = undefined;
  }

  /** The values of the start, asked once for config and settings together. */
  private _load(): Promise<ConfigServerValues | undefined> {
    this._loading ??= this._open();
    return this._loading;
  }

  /**
   * Opens the connection: the values of the first answer are the layer of the start; when the
   * server is down they come later, through a try in the background, and are applied as a change.
   */
  private async _open(): Promise<ConfigServerValues | undefined> {
    const options = this._options;
    if (options === undefined) {
      return undefined;
    }
    let first: ConfigServerValues | undefined;
    let hasStarted = false;
    connections.markOptional(AREA, NAME);
    await connections.open({
      area: AREA,
      name: NAME,
      open: async () => {
        const values = await this._fetch(options);
        this._version = values.version;
        if (hasStarted) {
          await this._applyLate(values);
        } else {
          first = values;
        }
      },
      unavailable: () => new ConfigServerUnavailableError(),
    });
    hasStarted = true;
    if (first === undefined) {
      log.warn('config server down', { client: options.client, service: options.service });
    }
    return first;
  }

  /**
   * One call to the server.
   * @throws {DeveloperError} `leyyo.config.server.invalid-answer` for an answer that is not values.
   */
  private async _fetch(options: Required<ConfigServerOptions>): Promise<ConfigServerValues> {
    const reply = await httpClients
      .get(options.client)
      .get(`/services/${encodeURIComponent(options.service)}/values`, {
        query: { environment: options.environment },
      });
    const body = reply.body as Partial<ConfigServerValues> | undefined;
    const isSections = (v: unknown): boolean =>
      v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v));
    if (
      typeof body !== 'object' ||
      typeof body.version !== 'number' ||
      !isSections(body.config) ||
      !isSections(body.settings)
    ) {
      throw new DeveloperError(
        'leyyo.config.server.invalid-answer',
        'The config server answered something that is not the values of a service',
        {
          client: options.client,
          service: options.service,
          hint: 'The answer is ConfigServerValues of @leyyo/app-types: { version, config, settings }.',
          fix: 'Point the HTTP client at the config server, or fix the answer of the server.',
        },
      );
    }
    return body as ConfigServerValues;
  }

  /** The values of a server that came back after the start, applied like a change while running. */
  private async _applyLate(values: ConfigServerValues): Promise<void> {
    const options = { actor: values.actor ?? AREA, reason: 'the config server is back' };
    log.info('config server back', { version: values.version });
    if (values.config !== undefined) {
      await configChanges.apply(values.config, options);
    }
    if (values.settings !== undefined) {
      await settingsChanges.apply(values.settings, options);
    }
  }
}

/** The client of the config server: `configServer.use({ client, environment })`. */
export const configServer: ConfigServer = new ConfigServerImpl();
