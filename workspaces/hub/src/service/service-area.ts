import type { ServiceDeclaration } from '@leyyo/app-types';
import { backgroundWork, config, hub, logger, systemInfo, type HubArea } from '@leyyo/core';
import { HubServiceConfig } from '../config/hub-service.config.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('ServiceArea'));

/** The name of the area. */
const AREA = 'service';
/** How much shorter than the interval a wait may be. */
const JITTER = 0.1;

/**
 * The service area of the hub (`docs/hooks.md` of leyyo/common-mono, section 13): the running
 * service says who it is (`service.declared`), at start and again within every interval, so a
 * central application can tell a stopped instance from a running one. Nothing comes down.
 */
export class ServiceArea {
  /** Drops the planned announcement. */
  private _cancel: (() => void) | undefined;

  /** The area to register on the hub. */
  area(): HubArea {
    return {
      name: AREA,
      declare: () => this._declare(),
      halt: () => {
        this._clear();
      },
    };
  }

  /** Drops the planned announcement. Only for tests. */
  $testReset(): void {
    this._clear();
  }

  /** What the service says, with the next announcement planned; nothing when a setting is missing. */
  private _declare(): Omit<ServiceDeclaration, 'serviceVersion'> | undefined {
    const settings = config.get(HubServiceConfig);
    const service = systemInfo.serviceName;
    const { application, component, environment, name } = settings;
    if (!service || !application || !component || !environment) {
      log.warn('the service is not announced to the hub: a setting is missing', {
        missing: [
          ...(service ? [] : ['name of package.json']),
          ...(application ? [] : ['HUB_SERVICE_APPLICATION']),
          ...(component ? [] : ['HUB_SERVICE_COMPONENT']),
          ...(environment ? [] : ['HUB_SERVICE_ENVIRONMENT']),
        ],
        fix: 'Set them in the deployment, or remove hubAreas.service() from the startup code.',
      });
      return undefined;
    }
    this._plan(settings.intervalMs);
    return {
      service,
      application,
      component,
      environment,
      instance:
        systemInfo.pid === undefined
          ? systemInfo.instance
          : `${systemInfo.instance}:${String(systemInfo.pid)}`,
      startedAt: systemInfo.startedAt.toISOString(),
      ...(name ? { name } : {}),
      ...(systemInfo.manifestDigest === undefined
        ? {}
        : { manifest: { digest: systemInfo.manifestDigest } }),
      hub: hub.areas().map((a) => ({ ...a, channels: [...a.channels] })),
    };
  }

  /**
   * Plans the next announcement from now. The hub asks for the declaration at each of its background
   * tries too, which moves the plan on: while the hub is down no second row of tries starts.
   */
  private _plan(intervalMs: number): void {
    this._clear();
    const waitMs = Math.round(intervalMs * (1 - Math.random() * JITTER));
    this._cancel = backgroundWork.retryLater(FQN.of('ServiceArea.announce'), waitMs, () =>
      hub.redeclare(AREA),
    );
  }

  private _clear(): void {
    this._cancel?.();
    this._cancel = undefined;
  }
}
