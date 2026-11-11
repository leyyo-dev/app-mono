// samet-define:literal
const ITEMS = ['none', 'declared', 'resolved'] as const;
/**
 * Which dependencies `/infra/info` lists: none, the ranges package.json names, or the versions
 * the lock file (or `node_modules`) resolved.
 */
export type InfoDependencies = (typeof ITEMS)[number];
/** Every way `/infra/info` lists the dependencies. */
export const InfoDependenciesItems: readonly [InfoDependencies, ...InfoDependencies[]] = ITEMS;
