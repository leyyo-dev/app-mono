/**
 * What a running service says about itself on `service.declared` of the hub, at start and again
 * every `HUB_SERVICE_INTERVAL_MS` (`hubAreas.service()` of `@leyyo/app-hub`): a central application
 * learns which applications run, where and in which version, and that an instance it no longer
 * hears from has stopped.
 */
export interface ServiceDeclaration {
  /** The name of the service: its package name without the npm scope. */
  service: string;
  /** The code of the application the service belongs to (`HUB_SERVICE_APPLICATION`). */
  application: string;
  /** The code of its part in the application (`HUB_SERVICE_COMPONENT`). */
  component: string;
  /** The code of the deployment it runs in, e.g. `prod-eu` (`HUB_SERVICE_ENVIRONMENT`). */
  environment: string;
  /**
   * The running process: `{pod}:{pid}`, the pod (or host) as the other messages of the hub name it;
   * without the pid on a runtime that has none.
   */
  instance: string;
  /** When the process started, ISO 8601 in UTC; a restart in the same pod changes it. */
  startedAt: string;
  /** A name to show (`HUB_SERVICE_NAME`), when one is set. */
  name?: string;
  /** The version of the service; missing when its package.json has none. */
  serviceVersion?: string;
  /**
   * The manifest the service was built with, by its content id (`systemInfo.manifestDigest`): it
   * names what `leyyo sync manifest` published, package and version included. Missing when the
   * process does not run from its build.
   */
  manifest?: { digest: string };
  /**
   * What of the hub the process uses, by area (`hub.areas()` of `@leyyo/core`). The manifests of its
   * packages name every channel there is; one that is not here, or not on, is not used.
   */
  hub?: ServiceHubArea[];
}

/** An area of the hub in a running service. */
export interface ServiceHubArea {
  area: string;
  /** Whether the area has a transport; without one nothing of it goes up or comes down. */
  isAttached: boolean;
  /** The channels it listens to and asks; what goes up has no switch of its own. */
  channels: {
    channel: string;
    direction: 'downstream' | 'request';
    /** Of a downstream one: every pod takes it, or one of them. */
    mode?: 'broadcast' | 'shared';
    isOn: boolean;
  }[];
}
