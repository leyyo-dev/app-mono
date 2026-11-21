// leyyo-define:literal
const ITEMS = ['applied', 'unchanged', 'refused', 'rolled-back'] as const;
/** How a change of a section ended. */
export type ChangeOutcome = (typeof ITEMS)[number];
/** The ways a change of a section ends. */
export const ChangeOutcomeItems: readonly [ChangeOutcome, ...ChangeOutcome[]] = ITEMS;
