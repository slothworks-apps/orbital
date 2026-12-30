/**
 * What the stats say of money that is not all known (canvas 84f). A sum has
 * `~` in front as soon as a part of it is an estimate, and `≥` where a part is
 * missing.
 */

/** One provider's part of a window of the stats. */
export interface ProviderStats {
  provider: string;
  /** What the user knows it as. */
  name: string;
  sessionCount: number;
  /** Counted as the window's total is: what was read, cached or not, and what was written, without the subagents'. */
  tokens: number;
  /** USD, what is known of it; null where nothing is, which is not zero. */
  cost: number | null;
  /** How much of `cost` is an estimate. */
  costEstimated: number;
  /** Sessions whose cost is not known, or only in part: `cost` is then the least it can be. */
  unpricedSessions: number;
}
