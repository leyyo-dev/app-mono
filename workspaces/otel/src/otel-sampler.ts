// leyyo-define:literal
const ITEMS = [
  'always_on',
  'always_off',
  'traceidratio',
  'parentbased_always_on',
  'parentbased_always_off',
  'parentbased_traceidratio',
] as const;
/**
 * The samplers of the OpenTelemetry specification (`OTEL_TRACES_SAMPLER`).
 * @see OpenTelemetry Specification
 */
export type OtelSampler = (typeof ITEMS)[number];
/** Every sampler. */
export const OtelSamplerItems: readonly [OtelSampler, ...OtelSampler[]] = ITEMS;
