import { Config, Field, Secret } from '@leyyo/core';
import type { InfoDependencies } from '../health/info-dependencies.ts';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Settings of the health probes, the metrics and the graceful shutdown (`INFRA_*`). Every value
 * has a default; only the metrics token differs per environment.
 */
@Config(FQN, { prefix: 'INFRA' })
export class InfraConfig {
  /**
   * Time between failing the readiness probe and stopping the application
   * (`INFRA_DRAIN_DELAY_MS`). Unset, 5000 where a load balancer has to notice the probe, and none
   * on a developer machine (`IS_LOCAL=true`, or `DEPLOY_ENV=development` outside Kubernetes), so
   * Ctrl-C and each restart of a watch end at once.
   */
  @Field('leyyo.core.Integer | undefined')
  drainDelayMs: number | undefined;
  /**
   * The process exits with 1 when the stop of the application takes longer
   * (`INFRA_FORCE_EXIT_AFTER_MS`), counted after `drainDelayMs`. It must cover the longest drain
   * of the services (a scheduler warns at start when its drain needs more); the Kubernetes
   * `terminationGracePeriodSeconds` must be above `drainDelayMs + forceExitAfterMs`.
   */
  @Field('leyyo.core.Integer<{ min: 1, max: 2147483647 }>')
  forceExitAfterMs = 10000;
  /** Time limit of a health check that sets none (`INFRA_CHECK_TIMEOUT_MS`). */
  @Field('leyyo.core.Integer<{ min: 1, max: 2147483647 }>')
  checkTimeoutMs = 2000;
  /** How long a readiness report is reused; `0` turns the cache off (`INFRA_CACHE_TTL_MS`). */
  @Field('leyyo.core.Integer<{ min: 0, max: 2147483647 }>')
  cacheTtlMs = 2000;
  /**
   * The metrics endpoint requires `Authorization: Bearer <token>` (`INFRA_METRICS_TOKEN`). Unset,
   * the endpoint is open only with `IS_LOCAL=true` or `DEPLOY_ENV=development` and refuses every
   * call elsewhere, unless `metricsAccess.use(...)` puts another check in place.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  metricsToken: string | undefined;
  /**
   * The base path of the Kubernetes probes, below the context path: `{path}/live`, `/startup`,
   * `/ready` (`INFRA_HEALTH_PATH`).
   */
  @Field('leyyo.core.PlainText')
  healthPath = 'infra';
  /**
   * The path of the metrics in the Prometheus text format, which Prometheus and the OpenTelemetry
   * Collector scrape (`INFRA_METRICS_PATH`).
   */
  @Field('leyyo.core.PlainText')
  metricsPath = 'infra/metrics';
  /**
   * The runtime dependencies `/infra/info` lists (`INFRA_INFO_DEPENDENCIES`): `none` (the
   * default); `declared`, the ranges of package.json; `resolved`, the versions the lock file
   * resolved. `/infra/info` answers every caller, so the versions are off by default: they tell
   * an attacker which known vulnerabilities to try.
   */
  @Field('leyyo.infra.InfoDependencies')
  infoDependencies: InfoDependencies = 'none';
  /**
   * Shows the components of `/infra/ready` (their names, `details`, `required`, `usedBy`) and the
   * `reason` of a `DOWN` to every caller (`INFRA_PUBLIC_READY_DETAILS`). Off by default: only a
   * caller that `metricsAccess` lets read the metrics (the bearer token of `INFRA_METRICS_TOKEN`
   * by default) gets them; any other caller gets only the `status`, with the same HTTP status.
   */
  @Field('boolean')
  publicReadyDetails = false;
  /**
   * Makes the checks of the required connections critical, so one that is down takes the pod out
   * of the service (`INFRA_CRITICAL_REQUIRED`). Off by default: a shared dependency that is down
   * must not take every pod out at once; the monitoring reads `required` instead.
   */
  @Field('boolean')
  criticalRequired = false;
  /** Node.js process metrics (`INFRA_COLLECT_DEFAULT_METRICS`). */
  @Field('boolean')
  collectDefaultMetrics = true;
}
