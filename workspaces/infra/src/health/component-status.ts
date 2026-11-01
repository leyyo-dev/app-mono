// samet-define:literal
const ITEMS = ['UP', 'DOWN'] as const;
/** Status of a single component. */
export type ComponentStatus = (typeof ITEMS)[number];
/** Every component status. */
export const ComponentStatusItems: readonly [ComponentStatus, ...ComponentStatus[]] = ITEMS;
