import type { PermissionModes } from '@orbital/shared/providers';

/**
 * A driver's permission modes, and what the Runner has to know of them beyond
 * their names (adr a-permission-mode-is-the-providers-own-word). A mode that
 * has no such meaning in a provider is left out.
 */
export interface DriverModes extends PermissionModes {
  /** Modes the provider has and Orbital does not offer: a session stored with one starts in it. */
  notOffered?: readonly string[];
  /** Modes that change nothing, beside the one that plans. */
  readOnly?: readonly string[];
  /** Modes that change nothing without a yes of the user to that one change, or refuse it. */
  asksFirst?: readonly string[];
  /** The mode in which nothing is asked: a permission ask that still arrives is allowed. */
  neverAsks?: string;
  /** The mode that only plans, and the one the session goes on in once its plan is approved. */
  plan?: { mode: string; approvedInto: string };
}

/**
 * The mode a session starts in, from the word stored for it or asked for.
 * None is the provider's default. A word the provider does not have was
 * written by another version or for another provider: what it allowed is not
 * known, so the session gets the most careful mode, never a freer one.
 */
export function startMode(modes: DriverModes, word: string | null | undefined): string {
  if (word === null || word === undefined || word === '') return modes.default;
  const has = modes.list.some((mode) => mode.id === word) || modes.notOffered?.includes(word) === true;
  return has ? word : modes.mostCareful;
}

/**
 * The mode of a session that one of `from` starts on another provider: that
 * one's usual mode where the parent may change things unasked, its planning
 * mode where the parent may not, or where what the parent may do is not known.
 * Never a freer one, whatever the parent has.
 */
export function childMode(from: DriverModes | null, parentMode: string, to: DriverModes): string {
  const mayChange = from !== null && parentMode !== from.plan?.mode && from.readOnly?.includes(parentMode) !== true &&
    from.asksFirst?.includes(parentMode) !== true &&
    (from.list.some(({ id }) => id === parentMode) || from.notOffered?.includes(parentMode) === true);
  return mayChange ? to.default : to.plan?.mode ?? to.mostCareful;
}
