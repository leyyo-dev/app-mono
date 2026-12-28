// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { OtelMetricsExporterItems } from './otel-metrics-exporter.ts';
import { OtelSamplerItems } from './otel-sampler.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(OtelSamplerItems, FQN.of('OtelSampler'));
defineLiteral(OtelMetricsExporterItems, FQN.of('OtelMetricsExporter'));
