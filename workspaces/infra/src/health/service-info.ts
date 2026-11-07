import { CommonConfig, config, systemInfo } from '@leyyo/core';

/**
 * Standard values of the service in the readiness report, from `systemInfo` and `CommonConfig`
 * of `@leyyo/core`. Values that would help an attacker (Node.js version, platform, pid) are left
 * out on purpose.
 */
export interface ServiceInfo {
  /** The package name without the npm scope, e.g. `order-service`. */
  name?: string;
  /** `DEPLOY_ENV`, otherwise `NODE_ENV`; only when one of them is really set. */
  environment?: string;
  region?: string;
  /** The commit the image was built from, set by the CI. */
  gitCommit?: string;
  /** ISO 8601 time of the build, set by the CI. */
  buildTime?: string;
  /** The pod or container name. */
  hostname: string;
  /** ISO 8601 time the process started. */
  startedAt: string;
}

/** Reads the {@link ServiceInfo} of the running service. */
class ServiceInfoReader {
  /** The values that are set; the config values only once the config is loaded. */
  read(): ServiceInfo {
    const info: ServiceInfo = {
      hostname: systemInfo.hostname,
      startedAt: systemInfo.startedAt.toISOString(),
    };
    this._assign(info, 'name', systemInfo.serviceName);
    if (config.isLoaded) {
      const common = config.get(CommonConfig);
      this._assign(info, 'environment', this._environment(common));
      this._assign(info, 'region', common.region);
      this._assign(info, 'gitCommit', common.gitCommit);
      this._assign(info, 'buildTime', common.buildTime?.toISOString());
    }
    return info;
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
export const serviceInfoReader = new ServiceInfoReader();
