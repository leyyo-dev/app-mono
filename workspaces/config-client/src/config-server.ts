import { connections, DeveloperError, logger, systemInfo } from '@leyyo/core';
import { configChanges, settingsChanges, type ChangeApplier } from '@leyyo/app-config';
import type { ConfigServerValues } from '@leyyo/app-types';
import { httpClients } from '@leyyo/http';
import { ConfigServerAnswerError } from './config-server-answer.error.ts';
import { ConfigServerUnavailableError } from './config-server-unavailable.error.ts';
import { FQN } from './leyyo/namespace.ts';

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
 * mounted settings file; secret and sealed fields and environment keys (`DB_PASSWORD`) are left
 * out, as the server never holds them (each logged by name). A value that does not fit leaves out
 * its section, which keeps the layers below; the service starts, and the config area of the hub
 * tells the server (`config.results`). When the server cannot be reached the service starts on the layers below,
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

const log = logger.named(FQN.of('ConfigServer'));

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
        isPerSection: true,
        version: () => this._version,
        load: async () => this._allowed(configChanges, (await this._load())?.config ?? {}),
      });
      settingsChanges.useRemote({
        name: AREA,
        isPerSection: true,
        version: () => this._version,
        load: async () => this._allowed(settingsChanges, (await this._load())?.settings ?? {}),
      });
    }
  }

  $testReset(): void {
    this._options = undefined;
    this._loading = undefined;
    this._version = undefined;
  }

  /**
   * The values of the start without what the server may not set, as a change while running drops
   * them: secret and sealed fields, and keys outside a section (environment keys).
   */
  private _allowed(
    changes: ChangeApplier,
    values: Readonly<Record<string, unknown>>,
  ): Record<string, unknown> {
    // By full path: the config joins `{ "a.b": { "c.d": 1 } }` to one key, wherever it is split.
    const closed = new Set(
      changes
        .schema()
        .flatMap((s) =>
          s.fields
            .filter((f) => f.isSecret || f.isSealed)
            .flatMap((f) => [`${s.name}.${f.key}`, `${s.name}.${f.field}`]),
        ),
    );
    const dropped: string[] = [];
    const allowed: Record<string, unknown> = {};
    for (const [name, keys] of Object.entries(values)) {
      if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) {
        dropped.push(name);
        continue;
      }
      const kept = Object.entries(keys).filter(([key]) => {
        const path = `${name}.${key}`;
        if (closed.has(path)) {
          dropped.push(path);
        }
        return !closed.has(path);
      });
      if (kept.length > 0) {
        allowed[name] = Object.fromEntries(kept);
      }
    }
    if (dropped.length > 0) {
      log.warn('values the config server may not set are left out', { keys: dropped });
    }
    return allowed;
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
      // The client only asks the config server (common-1687).
      direction: 'outbound',
      open: async (signal) => {
        const values = await this._fetch(options, signal);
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
   * @throws {ConfigServerAnswerError} for an answer that is not values (`null` too).
   */
  private async _fetch(
    options: Required<ConfigServerOptions>,
    signal: AbortSignal | undefined,
  ): Promise<ConfigServerValues> {
    const reply = await httpClients
      .get(options.client)
      .get(`/services/${encodeURIComponent(options.service)}/values`, {
        query: { environment: options.environment },
        // A server that accepts and never answers must not hold the request past the open.
        ...(signal === undefined ? {} : { signal }),
      });
    const body = reply.body as Partial<ConfigServerValues> | null | undefined;
    const isSections = (v: unknown): boolean =>
      v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v));
    if (
      typeof body !== 'object' ||
      body === null ||
      !Number.isSafeInteger(body.version) ||
      (body.version ?? -1) < 0 ||
      !isSections(body.config) ||
      !isSections(body.settings)
    ) {
      throw new ConfigServerAnswerError({ client: options.client, service: options.service });
    }
    return body as ConfigServerValues;
  }

  /** The values of a server that came back after the start, applied like a change while running. */
  private async _applyLate(values: ConfigServerValues): Promise<void> {
    // The version keeps a newer change of the hub, applied while the server was down, from being
    // undone by these older values (app-9).
    const options = {
      actor: values.actor ?? AREA,
      reason: 'the config server is back',
      version: values.version,
    };
    log.info('config server back', { version: values.version });
    if (values.config !== undefined) {
      const results = await configChanges.apply(values.config, options);
      configChanges.reportSource({ version: values.version, results });
    }
    if (values.settings !== undefined) {
      const results = await settingsChanges.apply(values.settings, options);
      settingsChanges.reportSource({ version: values.version, results });
    }
  }
}

/** The client of the config server: `configServer.use({ client, environment })`. */
export const configServer: ConfigServer = new ConfigServerImpl();
