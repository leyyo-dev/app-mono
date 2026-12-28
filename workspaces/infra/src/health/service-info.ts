import {
  backgroundWork,
  CommonConfig,
  config,
  DeveloperError,
  logger,
  processHost,
  systemInfo,
  testResets,
} from '@leyyo/core';
import { InfraConfig } from '../config/infra.config.ts';
import { health } from './health.service.ts';
import { serviceDependencies } from './service-dependencies.ts';
import type { ServiceStage } from './service-stage.ts';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Who the service is and how long it has been up: the answer of `/infra/info`, from `systemInfo`
 * and `CommonConfig` of `@leyyo/core`, the same values the hub reads. Values that would help an
 * attacker (Node.js version, platform, pid) are left out on purpose.
 */
export interface ServiceInfo {
  /** The package name without the npm scope, e.g. `order-service`. */
  name?: string;
  /** The version of the application's package. */
  version?: string;
  /** The version of `@leyyo/core` it runs on. */
  coreVersion?: string;
  /** `DEPLOY_ENV`, otherwise `NODE_ENV`; only when one of them is really set. */
  environment?: string;
  region?: string;
  /** The commit the image was built from, set by the CI. */
  gitCommit?: string;
  /**
   * ISO 8601 time of the build, set by the CI.
   * @see ISO 8601
   */
  buildTime?: string;
  /** The pod or container name. */
  hostname: string;
  /** The Kubernetes node (`NODE_NAME` from the Downward API). */
  node?: string;
  /** The Kubernetes namespace (`POD_NAMESPACE` from the Downward API). */
  namespace?: string;
  /** The address of the pod (`POD_IP` from the Downward API). */
  podIp?: string;
  /**
   * ISO 8601 time the process started.
   * @see ISO 8601
   */
  startedAt: string;
  uptimeSeconds: number;
  stage: ServiceStage;
  /**
   * How many works deferred after their answer (`asl.defer`, `backgroundWork.defer` of
   * `@leyyo/core`) have not settled yet, at the time of the request: work a stop would wait for.
   * The gauge `background_work_pending` follows the same count over time.
   */
  backgroundWorkPending: number;
  /**
   * The runtime dependencies of the application by name: the ranges of package.json, or the
   * resolved versions (`INFRA_INFO_DEPENDENCIES`); left out with `none`.
   */
  dependencies?: Readonly<Record<string, string>>;
  /** The parts packages added (`serviceInfoReader.addPart`), by name. */
  parts?: Record<string, Readonly<Record<string, unknown>>>;
}

/**
 * A part of `/infra/info` a package adds: what it has and how it is set up (its connections, its
 * jobs), read on every request. Metadata only: never counts, durations or other measurements,
 * which are the metrics' (leyyo/common-mono `docs/hooks.md`, section 1).
 */
export type ServiceInfoPart = () => Readonly<Record<string, unknown>>;

const PART_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const log = logger.named(FQN.of('ServiceInfo'));
/** Reads the {@link ServiceInfo} of the running service. */
export interface ServiceInfoReader {
  /**
   * Adds a part of a package under its name (`scheduler`, `graphdb`), read on every request of
   * `/infra/info`; a part that throws is logged and left out. A package adds it only when the
   * application has imported `@leyyo/app-infra` (`packageGuard.has('@leyyo/app-infra')`).
   * @throws {DeveloperError} `leyyo.infra.info.invalid-part-name`, `leyyo.infra.info.duplicate-part`.
   */
  addPart(name: string, part: ServiceInfoPart): void;
  /** Forgets the parts. Only for tests. */
  $testReset(): void;
  /** The values that are set; the config values only once the config is loaded. */
  read(): ServiceInfo;
}

class ServiceInfoReaderImpl implements ServiceInfoReader {
  private readonly _parts = new Map<string, ServiceInfoPart>();

  addPart(name: string, part: ServiceInfoPart): void {
    if (!PART_NAME.test(name)) {
      throw new DeveloperError(
        'leyyo.infra.info.invalid-part-name',
        `The service info part name ${name} is not lowercase kebab-case`,
        {
          name,
          hint: 'A part is a key of the answer of /infra/info; its names are lowercase kebab-case, like the names of the health checks.',
          fix: "Name the part in lowercase kebab-case: serviceInfoReader.addPart('scheduler', () => ({ jobs })).",
        },
      );
    }
    if (this._parts.has(name)) {
      throw new DeveloperError(
        'leyyo.infra.info.duplicate-part',
        `The service info part ${name} is added twice`,
        {
          name,
          hint: 'The answer of /infra/info has one entry per part name; a second part of the same name would hide the first.',
          fix: `Add "${name}" once (e.g. in one @OnBootstrap hook), or give the second part another name.`,
        },
      );
    }
    this._parts.set(name, part);
  }

  $testReset(): void {
    this._parts.clear();
  }

  read(): ServiceInfo {
    const info: ServiceInfo = {
      hostname: systemInfo.instance,
      startedAt: systemInfo.startedAt.toISOString(),
      uptimeSeconds: Math.round(processHost.uptimeSeconds()),
      stage: health.isShuttingDown ? 'draining' : health.isStarted ? 'ready' : 'starting',
      backgroundWorkPending: backgroundWork.pending,
    };
    this._assign(info, 'name', systemInfo.serviceName);
    this._assign(info, 'version', systemInfo.version);
    this._assign(info, 'coreVersion', systemInfo.coreVersion);
    if (config.isLoaded) {
      const common = config.get(CommonConfig);
      this._assign(info, 'environment', this._environment(common));
      this._assign(info, 'region', common.region);
      this._assign(info, 'gitCommit', common.gitCommit);
      this._assign(info, 'buildTime', common.buildTime?.toISOString());
      this._assign(info, 'node', common.nodeName);
      this._assign(info, 'namespace', common.podNamespace);
      this._assign(info, 'podIp', common.podIp);
      this._assign(
        info,
        'dependencies',
        serviceDependencies.read(config.get(InfraConfig).infoDependencies),
      );
    }
    const parts = this._readParts();
    if (parts !== undefined) {
      info.parts = parts;
    }
    return info;
  }

  private _readParts(): Record<string, Readonly<Record<string, unknown>>> | undefined {
    if (this._parts.size === 0) {
      return undefined;
    }
    const parts: Record<string, Readonly<Record<string, unknown>>> = {};
    for (const [name, part] of this._parts) {
      try {
        parts[name] = part();
      } catch (e) {
        // Never in the way: the rest of the answer still comes.
        log.warn('a part of the service info failed and is left out', e, { part: name });
      }
    }
    return parts;
  }

  // Both keys default to `development`; only a value that is really set counts.
  private _environment(common: CommonConfig): string | undefined {
    const filled = new Set(
      config
        .report()
        .filter((r) => r.status === 'filled')
        .map((r) => r.key),
    );
    if (filled.has('DEPLOY_ENV')) {
      return common.deployEnv;
    }
    return filled.has('NODE_ENV') ? common.nodeEnv : undefined;
  }

  private _assign<K extends keyof ServiceInfo>(
    info: ServiceInfo,
    key: K,
    value: ServiceInfo[K] | undefined,
  ): void {
    if (value !== undefined && value !== '') {
      info[key] = value;
    }
  }
}

/** Reads the service info of the process. */
export const serviceInfoReader: ServiceInfoReader = new ServiceInfoReaderImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.infra.service-info', () => {
  serviceInfoReader.$testReset();
  serviceDependencies.$testReset();
});
