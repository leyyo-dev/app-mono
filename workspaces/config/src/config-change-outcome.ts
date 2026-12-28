// leyyo-define:literal
const ITEMS = ['applied', 'unchanged', 'refused', 'rolled-back'] as const;
/** How a change of a section ended. */
export type ConfigChangeOutcome = (typeof ITEMS)[number];
/** The ways a change of a section ends. */
export const ConfigChangeOutcomeItems: readonly [ConfigChangeOutcome, ...ConfigChangeOutcome[]] =
  ITEMS;
