// leyyo-define:value-form -- the form health endpoints answer, as Spring Boot Actuator does
// leyyo-define:literal
const ITEMS = ['UP', 'DOWN'] as const;
/** Status of a single component. */
export type ComponentStatus = (typeof ITEMS)[number];
/** Every component status. */
export const ComponentStatusItems: readonly [ComponentStatus, ...ComponentStatus[]] = ITEMS;
