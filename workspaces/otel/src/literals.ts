// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { OtelMetricsExporterItems } from './otel-metrics-exporter.ts';
import { OtelSamplerItems } from './otel-sampler.ts';

defineLiteral(OtelSamplerItems, 'leyyo.otel.OtelSampler');
defineLiteral(OtelMetricsExporterItems, 'leyyo.otel.OtelMetricsExporter');
