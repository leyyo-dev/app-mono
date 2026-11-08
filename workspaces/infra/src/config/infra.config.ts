import { Config, Field, Secret } from '@leyyo/core';

/**
 * Settings of the health probes, the metrics and the graceful shutdown (`INFRA_*`). Every value
 * has a default; only the metrics token differs per environment.
 */
@Config('leyyo.infra.InfraConfig', { prefix: 'INFRA' })
export class InfraConfig {
  /** Time between failing the readiness probe and stopping the application (`INFRA_DRAIN_DELAY_MS`). */
  @Field('integer') drainDelayMs = 5000;
  /** The process exits with 1 when the shutdown takes longer (`INFRA_FORCE_EXIT_AFTER_MS`). */
  @Field('integer') forceExitAfterMs = 10000;
  /** Time limit of a health check that sets none (`INFRA_CHECK_TIMEOUT_MS`). */
  @Field('integer') checkTimeoutMs = 2000;
  /** How long a readiness report is reused; `0` turns the cache off (`INFRA_CACHE_TTL_MS`). */
  @Field('integer') cacheTtlMs = 2000;
  /** When set, the metrics endpoint requires `Authorization: Bearer <token>` (`INFRA_METRICS_TOKEN`). */
  @Field('text | undefined') @Secret() metricsToken: string | undefined;
  /**
   * The base path of the Kubernetes probes, below the context path: `{path}/live`, `/startup`,
   * `/ready` (`INFRA_HEALTH_PATH`).
   */
  @Field('text') healthPath = 'infra';
  /**
   * The path of the metrics in the Prometheus text format, which Prometheus and the OpenTelemetry
   * Collector scrape (`INFRA_METRICS_PATH`).
   */
  @Field('text') metricsPath = 'infra/metrics';
  /** Node.js process metrics (`INFRA_COLLECT_DEFAULT_METRICS`). */
  @Field('boolean') collectDefaultMetrics = true;
}
