// leyyo-define:value-form -- the form health endpoints answer, as Spring Boot Actuator does
// leyyo-define:literal
const ITEMS = ['UP', 'DOWN', 'DEGRADED'] as const;
/** Overall status of a service. */
export type HealthStatus = (typeof ITEMS)[number];
/** Every overall status. */
export const HealthStatusItems: readonly [HealthStatus, ...HealthStatus[]] = ITEMS;
