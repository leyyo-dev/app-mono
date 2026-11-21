// leyyo-define:literal
const ITEMS = ['starting', 'ready', 'draining'] as const;
/** Where the service is in its life: before the start, serving, going down. */
export type ServiceStage = (typeof ITEMS)[number];
/** Every stage of a service. */
export const ServiceStageItems: readonly [ServiceStage, ...ServiceStage[]] = ITEMS;
