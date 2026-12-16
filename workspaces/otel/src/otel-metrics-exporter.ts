// leyyo-define:literal
const ITEMS = ['none', 'otlp'] as const;
/**
 * Where the metrics go besides the Prometheus endpoint of `@leyyo/app-infra`
 * (`OTEL_METRICS_EXPORTER`): `none`, or `otlp` to the Collector.
 * @see OpenTelemetry Specification
 */
export type OtelMetricsExporter = (typeof ITEMS)[number];
/** Every metrics exporter. */
export const OtelMetricsExporterItems: readonly [OtelMetricsExporter, ...OtelMetricsExporter[]] =
  ITEMS;
