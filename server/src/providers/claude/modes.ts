import type { DriverModes } from '../modes.js';

/**
 * The permission modes of the CLI that Orbital offers, ordered by escalating
 * autonomy. The CLI also has `default` and `dontAsk`; Orbital offers neither,
 * see `docs/superpowers/specs/2026-09-17-permission-mode-dots-design.md`. The
 * web app words and colours these in `web/src/lib/permissionModes.ts`.
 */
export const CLAUDE_MODES = {
  list: [
    { id: 'plan', name: 'plan', description: 'Read-only. Proposes a plan before acting.', asksFor: null, neverAsks: false, family: 'plan' },
    { id: 'acceptEdits', name: 'acceptEdits', description: 'Edits files freely; asks before shell commands.', asksFor: null, neverAsks: false, family: 'action' },
    { id: 'auto', name: 'auto', description: 'Runs unattended; a classifier vets each command.', asksFor: null, neverAsks: false, family: 'action' },
    { id: 'bypassPermissions', name: 'bypassPermissions', description: 'Never asks. Sandboxed repos only.', asksFor: null, neverAsks: true, family: 'action' },
  ],
  default: 'acceptEdits',
  mostCareful: 'plan',
  notOffered: ['default', 'dontAsk'],
  asksFirst: ['default', 'dontAsk'],
  neverAsks: 'bypassPermissions',
  /**
   * `acceptEdits` rather than a choice between it and "keep asking": Orbital
   * offers no ask-about-everything mode, and adding one changes the launch
   * picker, its artboard and the lists pinned to it. `acceptEdits` still
   * routes every shell command through the permission card, so an approved
   * plan is not a blank cheque (adr: an-approved-plan-continues-in-acceptedits).
   */
  plan: { mode: 'plan', approvedInto: 'acceptEdits' },
} as const satisfies DriverModes;
