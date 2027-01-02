/** The permission modes of a crew's members (spec 2026-12-29-crew-design § Rights). */

import { childMode, type DriverModes } from '../providers/modes.js';

/**
 * How much a mode allows, the least first: planning, one that asks before
 * everything, then the offered ones in the order their provider lists them,
 * which goes from narrow to wide. One it does not know is the narrowest.
 */
export function rankOf(modes: DriverModes, mode: string): number {
  if (modes.asksFirst?.includes(mode)) return 0;
  return modes.list.findIndex(({ id }) => id === mode);
}

export function narrower(modes: DriverModes, a: string, b: string): string {
  return rankOf(modes, a) <= rankOf(modes, b) ? a : b;
}

/** Whether a session in this mode may hand out work: a planning one only proposes. */
export function mayStartMembers(modes: DriverModes, mode: string): boolean {
  return mode !== modes.plan?.mode;
}

/**
 * The mode of a member: the narrower of its role's and its parent's. A role
 * that only reads asks about each command unless the parent's mode decides
 * those itself, and then it gets no more than the widest mode that still has
 * them checked. A parent that went back to planning leaves its members asking
 * first: a plan of theirs would be one more thing to approve. Where a provider
 * has a mode that changes nothing, that is the one a reader runs in.
 */
export function memberMode(modes: DriverModes, role: { access: 'write' | 'read'; mode: string | null }, parent: string): string {
  const careful = modes.asksFirst?.[0] ?? modes.readOnly?.[0] ?? modes.default;
  if (parent === modes.plan?.mode) return careful;
  if (role.access === 'write') return role.mode === null ? parent : narrower(modes, role.mode, parent);
  if (modes.readOnly?.[0] !== undefined) return modes.readOnly[0];
  const checked = modes.list.filter((m) => !m.neverAsks).at(-1)?.id;
  return checked !== undefined && rankOf(modes, parent) >= rankOf(modes, checked) ? checked : careful;
}

/**
 * The same for a member on another provider than its parent, whose word means
 * nothing there: it gets what `childMode` makes of the parent's, and the
 * role's own mode only where its provider has it.
 */
export function memberModeAcross(
  from: DriverModes | null, parent: string, to: DriverModes, role: { access: 'write' | 'read'; mode: string | null },
): string {
  const mode = to.list.some(({ id }) => id === role.mode) ? role.mode : null;
  return memberMode(to, { access: role.access, mode }, childMode(from, parent, to));
}
