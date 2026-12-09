import type { MoveAnswer, RelocationChoice, RelocationOptions } from '@orbital/shared/relocation'
import { WORKTREES_DIR } from '@orbital/shared/worktree'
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
  /**
   * The desktop strip's short label (canvas 75b, variant B): `Restore`, or
   * `Continue in <folder>`. The phone's sheet words Restore out in full.
   */
  label: string
  /** What the label leaves out, for its tooltip (75b). */
  tip: string
  /** The folder the session continues in. */
  path: string
  /** `restore`: the branch the worktree comes back on. */
  branch?: string
}

/** A path's last segment: the folder a choice names. */
export function folderName(path: string): string {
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
  const { restore, repo } = options
  if (restore) {
    rows.push({
      choice: 'restore', label: 'Restore', branch: restore.branch, path: restore.path,
      tip: `Restore the worktree on ${restore.branch} at the same path`,
    })
  }
  if (repo) {
    // The worktree's own repository is its main checkout; one found above a
    // missing folder is named by its path alone.
    const main = restore !== null || options.path.includes(WORKTREES_SEGMENT)
    rows.push({
      choice: 'repo', label: `Continue in ${folderName(repo.path)}`, path: repo.path,
      tip: main ? `Continue in the main checkout, ${repo.path}` : `Continue in ${repo.path}`,
    })
  }
  return rows
}

const WORKTREES_SEGMENT = `/${WORKTREES_DIR}/`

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

/** What the notice says when nothing can be offered (canvas 75b NONE). */
export const NOTHING_TO_CONTINUE_IN = 'No folder to continue in — the message stays in the composer.'

/**
 * The line a move by hand leaves (canvas 75d): done, or when the turn ends,
 * naming the folder it goes to.
 */
export function moveOutcome(answer: Pick<MoveAnswer, 'deferred' | 'cwd'>): string {
  const name = folderName(answer.cwd)
  return answer.deferred
    ? `Moves to ${name} when this turn ends.`
    : `Moved to ${name} — the next message continues there.`
}

/** What a choice that failed is titled on the strip (canvas 75b FAILURE, variant B). */
export const FAILED_TITLE: Record<RelocationChoice, string> = {
  restore: 'Couldn’t restore',
  repo: 'Couldn’t continue',
}

/** The phone's line when the session's Mac cannot choose a folder yet (canvas 75c OLDER MAC). */
export function needsNewerMac(macName: string): string {
  return `${macName} needs a newer Orbital to choose a folder for this session.`
}

/** The menu row's label (spec § Moving a session by hand). */
export const MOVE_TO_MAIN_CHECKOUT = 'Move to the main checkout'

