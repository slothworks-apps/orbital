/**
 * Moving a session to another folder (spec
 * 2026-12-08-move-a-session-to-another-folder-design): what the Mac answers
 * and what the desktop and the phone show of it.
 */

/**
 * What a send to a session whose folder is gone is refused with (409
 * `folder_missing`), and what a phone or a Mac without the choice shows of it.
 */
export const FOLDER_MISSING_MESSAGE = 'The session\'s folder is gone — open it on the Mac to choose where to continue.';

/** *Restore the worktree*: `git worktree add` at the same path, on the session's branch. */
export interface RestoreOption {
  /** The worktree root to add again. */
  path: string;
  repo: string;
  branch: string;
  /** Only `origin` has the branch: it is checked out tracking `origin/<branch>`. */
  fromOrigin: boolean;
}

/** What `GET /api/sessions/:id/relocation` answers. */
export interface RelocationOptions {
  /** The folder the session would be started in. */
  path: string;
  /** Whether that folder is gone; when it is not, nothing is offered. */
  missing: boolean;
  restore: RestoreOption | null;
  /** *Continue in the repository*: the folder the session's home moves to. */
  repo: { path: string } | null;
}

/** `POST /api/sessions/:id/relocate`'s choice. */
export type RelocationChoice = 'restore' | 'repo';

/** What a move or a relocation answered: done now, or waiting for the session's turn to end. */
export interface MoveAnswer {
  ok: true;
  /** The folder the session works in from its next message. */
  cwd: string;
  deferred: boolean;
  /** Said to the agent that asked for the move. */
  message: string;
}
