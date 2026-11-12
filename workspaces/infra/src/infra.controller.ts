import { config, type HandlerContext } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller, HTTP_REQUEST, HTTP_RESPONSE } from '@leyyo/server';
import { InfraConfig } from './config/infra.config.ts';
import { health, type HealthReport } from './health/health.service.ts';
import type { HealthStatus } from './health/health-status.ts';
import { metricsAccess } from './metrics/metrics-access.ts';
import { MetricsUnauthorizedError } from './metrics/metrics-unauthorized.error.ts';
import { metrics } from './metrics/metrics.service.ts';
import { serviceInfoReader, type ServiceInfo } from './health/service-info.ts';

/** The answer of the liveness and startup probes. */
export interface ProbeAnswer {
  readonly status: HealthStatus;
}

/** A path of `InfraConfig`, read when the routes are mounted; its default before the config. */
function infraPath(key: 'healthPath' | 'metricsPath'): string {
  return config.isLoaded ? config.get(InfraConfig)[key] : new InfraConfig()[key];
}

/** Answers with `Cache-Control: no-store`: probes and metrics are never cached. */
function noStore(ctx: HandlerContext | undefined): void {
  ctx?.find(HTTP_RESPONSE)?.setHeader('Cache-Control', 'no-store');
}

/**
 * The Kubernetes probes, below the context path of the HTTP server and `INFRA_HEALTH_PATH`
 * (`infra` by default): `/{basic-name}/infra/live`, `/startup`, `/ready`, and `/info`, who the
 * service is. Never expose them outside the cluster.
 */
@Controller({ path: () => infraPath('healthPath') })
export class InfraController {
  /** Liveness: independent of every dependency, so an outage elsewhere never restarts the pod. */
  @Get('/live')
  live(_input: unknown, ctx?: HandlerContext): ProbeAnswer {
    noStore(ctx);
    return { status: 'UP' };
  }

  /** Startup: `UP` once the application is ready, 503 before. */
  @Get('/startup')
  startup(_input: unknown, ctx?: HandlerContext): ProbeAnswer {
    noStore(ctx);
    if (health.isStarted) {
      return { status: 'UP' };
    }
    ctx?.find(HTTP_RESPONSE)?.setStatus(503);
    return { status: 'DOWN' };
  }

  /** Readiness: the report of the checks; 503 when `DOWN`. */
  @Get('/ready')
  async ready(_input: unknown, ctx?: HandlerContext): Promise<HealthReport> {
    noStore(ctx);
    const report = await health.check();
    if (report.status === 'DOWN') {
      ctx?.find(HTTP_RESPONSE)?.setStatus(503);
    }
    return report;
  }

  /** Who the service is and how long it has been up; never cached. */
  @Get('/info')
  info(_input: unknown, ctx?: HandlerContext): ServiceInfo {
    noStore(ctx);
    return serviceInfoReader.read();
  }
}

/**
 * The metrics in the Prometheus text format at `INFRA_METRICS_PATH` (`infra/metrics` by default),
 * below the context path; Prometheus and the OpenTelemetry Collector scrape it. Never expose it
 * through the public gateway.
 */
@Controller({ path: () => infraPath('metricsPath') })
export class InfraMetricsController {
  /**
   * The metrics in the Prometheus text format, when `metricsAccess` allows the call (the bearer
   * token of `INFRA_METRICS_TOKEN` by default).
   * @throws {MetricsUnauthorizedError} when it refuses, with its challenge in `WWW-Authenticate`.
   */
  @Get()
  async metrics(_input: unknown, ctx?: HandlerContext): Promise<string> {
    const response = ctx?.find(HTTP_RESPONSE);
    noStore(ctx);
    const headers = ctx?.find(HTTP_REQUEST)?.headers ?? {};
    const answer = await metricsAccess.check({ headers });
    if (!answer.isAllowed) {
      response?.setHeader('WWW-Authenticate', answer.challenge);
      throw new MetricsUnauthorizedError();
    }
    response?.setContentType(metrics.contentType);
    return metrics.render();
  }
}
