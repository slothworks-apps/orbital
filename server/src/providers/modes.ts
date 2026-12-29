import type { PermissionModes } from '@orbital/shared/providers';

/**
 * A driver's permission modes, and what the Runner has to know of them beyond
 * their names (adr a-permission-mode-is-the-providers-own-word). A mode that
 * has no such meaning in a provider is left out.
 */
export interface DriverModes extends PermissionModes {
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
export function startMode(modes: PermissionModes, word: string | null | undefined): string {
  if (word === null || word === undefined || word === '') return modes.default;
  return modes.list.some((mode) => mode.id === word) ? word : modes.mostCareful;
}
