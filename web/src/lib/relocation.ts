import type { MoveAnswer, RelocationChoice, RelocationOptions } from '@orbital/shared/relocation'
import { ApiError } from './api'

/**
 * Moving a session to another folder (spec
 * 2026-12-08-move-a-session-to-another-folder-design): the words and the
 * readings the desktop's notice and the phone's share.
 */

/** What a 409 `folder_missing` names: the folder that is gone, and the Mac's sentence for it. */
export interface FolderMissingRefusal {
  path: string | null
  message: string | null
}

/** The `folder_missing` refusal an error carries, or null for any other error. */
export function folderMissingOf(err: unknown): FolderMissingRefusal | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null
  let body: unknown
  try {
    body = JSON.parse(err.message)
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null) return null
  const { error, path, message } = body as { error?: unknown; path?: unknown; message?: unknown }
  if (error !== 'folder_missing') return null
  return { path: typeof path === 'string' ? path : null, message: typeof message === 'string' ? message : null }
}

/** One choice the notice offers, in the order it offers them. */
export interface RelocationRow {
  choice: RelocationChoice
  label: string
  /** The folder the session continues in, as the row names it. */
  path: string
}

/** A path's last segment: the folder a choice names. */
function folderName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path
}

/**
 * The notice's choices: the worktree back first, then the repository, named
 * by its folder — the one offered is the session's repository, or the git
 * repository found above a missing folder, so the label says which.
 */
export function relocationRows(options: RelocationOptions | null): RelocationRow[] {
  if (!options?.missing) return []
  const rows: RelocationRow[] = []
  if (options.restore) {
    rows.push({ choice: 'restore', label: `Restore the worktree on ${options.restore.branch}`, path: options.restore.path })
  }
  if (options.repo) rows.push({ choice: 'repo', label: `Continue in ${folderName(options.repo.path)}`, path: options.repo.path })
  return rows
}

/** The code of a route's JSON refusal (`{ error: <code> }`), or null. */
export function refusalCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null
  try {
    const body = JSON.parse(err.message) as { error?: unknown }
    return typeof body?.error === 'string' ? body.error : null
  } catch {
    return null
  }
}

/** What the notice says when nothing can be offered. */
export const NOTHING_TO_CONTINUE_IN = 'No folder to continue in was found. The message stays in the composer.'

/** The line a move by hand leaves: done now, or when the turn ends. */
export function moveOutcome(answer: Pick<MoveAnswer, 'deferred' | 'cwd'>): string {
  return answer.deferred
    ? `Moves to ${answer.cwd} when this turn ends.`
    : `Moved to ${answer.cwd} — the next message continues there.`
}

/** The menu row's label (spec § Moving a session by hand). */
export const MOVE_TO_MAIN_CHECKOUT = 'Move to the main checkout'

