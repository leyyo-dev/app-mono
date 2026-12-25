import { config, Fqn, logger, NoInput, RawOutput, type HandlerContext } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller, HTTP_REQUEST, HTTP_RESPONSE } from '@leyyo/server';
import { InfraConfig } from './config/infra.config.ts';
import { health, type HealthReport } from './health/health.service.ts';
import type { HealthStatus } from './health/health-status.ts';
import { metricsAccess } from './metrics/metrics-access.ts';
import { MetricsUnauthorizedError } from './metrics/metrics-unauthorized.error.ts';
import { metrics } from './metrics/metrics.service.ts';
import { serviceInfoReader, type ServiceInfo } from './health/service-info.ts';

const log = logger.named('leyyo.infra.InfraController');

/** How long readiness waits for the check that decides about its details. */
const DETAILS_TIMEOUT_MS = 500;

/** The answer of the liveness and startup probes. */
export interface ProbeAnswer {
  readonly status: HealthStatus;
}

/** What the infra routes share: their paths and their answers that are never cached. */
interface InfraRoutes {
  /** A path of `InfraConfig`, read when the routes are mounted; its default before the config. */
  pathOf(key: 'healthPath' | 'metricsPath'): string;
  /** Answers with `Cache-Control: no-store`: probes and metrics are never cached. */
  noStore(ctx: HandlerContext | undefined): void;
}

class InfraRoutesImpl implements InfraRoutes {
  pathOf(key: 'healthPath' | 'metricsPath'): string {
    return config.isLoaded ? config.get(InfraConfig)[key] : new InfraConfig()[key];
  }

  noStore(ctx: HandlerContext | undefined): void {
    ctx?.find(HTTP_RESPONSE)?.setHeader('Cache-Control', 'no-store');
  }
}

/** The shared parts of the infra routes (not exported from the package). */
const infraRoutes: InfraRoutes = new InfraRoutesImpl();

/**
 * The Kubernetes probes, below the context path of the HTTP server and `INFRA_HEALTH_PATH`
 * (`infra` by default): `/{basic-name}/infra/live`, `/startup`, `/ready`, and `/info`, who the
 * service is. Never expose them outside the cluster; they answer without credentials, so the
 * details of `/ready` need the metrics credentials and `/info` lists no dependency versions by
 * default. Its FQN is Leyyo's, so a bulk request of
 * `@leyyo/app-bulk` never reaches it.
 */
@Fqn('leyyo.infra.InfraController')
@Controller({
  path: () => infraRoutes.pathOf('healthPath'),
  isInternal: true,
  hasOwnSecurity: true,
})
export class InfraController {
  /** Liveness: independent of every dependency, so an outage elsewhere never restarts the pod. */
  @Get('/live')
  @NoInput()
  @RawOutput()
  live(_input: undefined, ctx?: HandlerContext): ProbeAnswer {
    infraRoutes.noStore(ctx);
    return { status: 'UP' };
  }

  /** Startup: `UP` once the application is ready, 503 before. */
  @Get('/startup')
  @NoInput()
  @RawOutput()
  startup(_input: undefined, ctx?: HandlerContext): ProbeAnswer {
    infraRoutes.noStore(ctx);
    if (health.isStarted) {
      return { status: 'UP' };
    }
    ctx?.find(HTTP_RESPONSE)?.setStatus(503);
    return { status: 'DOWN' };
  }

  /**
   * Readiness: the status of the checks; 503 when `DOWN`. The full report (the components and the
   * `reason`) goes only to a caller that `metricsAccess` lets read the metrics, or to every caller
   * with `INFRA_PUBLIC_READY_DETAILS=true`; anyone else gets only the status, which is all a probe
   * reads, so the route never tells which databases and services the application uses. A check that fails
   * or takes longer than half a second counts as a no; the status never depends on it.
   */
  @Get('/ready')
  @NoInput()
  @RawOutput()
  async ready(_input: undefined, ctx?: HandlerContext): Promise<HealthReport | ProbeAnswer> {
    infraRoutes.noStore(ctx);
    const report = await health.check();
    if (report.status === 'DOWN') {
      ctx?.find(HTTP_RESPONSE)?.setStatus(503);
    }
    if (config.isLoaded && config.get(InfraConfig).publicReadyDetails) {
      return report;
    }
    const headers = ctx?.find(HTTP_REQUEST)?.headers ?? {};
    return (await this._mayReadDetails(headers)) ? report : { status: report.status };
  }

  /**
   * Whether `metricsAccess` lets the caller read the report. A check that fails or takes longer
   * than `DETAILS_TIMEOUT_MS` says no: the probe never depends on what the check asks.
   */
  private async _mayReadDetails(
    headers: Readonly<Record<string, string | undefined>>,
  ): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, DETAILS_TIMEOUT_MS);
    });
    const allowed = metricsAccess.check({ headers }).then(
      (answer) => answer.isAllowed,
      (e: unknown) => {
        log.debug('the metrics access check failed; readiness shows no details', e);
        return false;
      },
    );
    try {
      return await Promise.race([allowed, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Who the service is and how long it has been up; never cached. */
  @Get('/info')
  @NoInput()
  @RawOutput()
  info(_input: undefined, ctx?: HandlerContext): ServiceInfo {
    infraRoutes.noStore(ctx);
    return serviceInfoReader.read();
  }
}

/**
 * The metrics in the Prometheus text format at `INFRA_METRICS_PATH` (`infra/metrics` by default),
 * below the context path; Prometheus and the OpenTelemetry Collector scrape it. Never expose it
 * through the public gateway. Its FQN is Leyyo's, so a bulk request never reaches it.
 */
@Fqn('leyyo.infra.InfraMetricsController')
@Controller({
  path: () => infraRoutes.pathOf('metricsPath'),
  isInternal: true,
  hasOwnSecurity: true,
})
export class InfraMetricsController {
  /**
   * The metrics in the Prometheus text format, when `metricsAccess` allows the call (the bearer
   * token of `INFRA_METRICS_TOKEN` by default).
   * @see Prometheus exposition format
   * @throws {MetricsUnauthorizedError} when it refuses, with its challenge in `WWW-Authenticate`.
   */
  @Get()
  @NoInput()
  @RawOutput()
  async metrics(_input: undefined, ctx?: HandlerContext): Promise<string> {
    const response = ctx?.find(HTTP_RESPONSE);
    infraRoutes.noStore(ctx);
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
