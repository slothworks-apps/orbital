import { addedText, lineGroups, prChecksText, prReviewText, prStateText, removedText } from '../../lib/branchStatus'
import type { BranchLines, BranchPr, GitLocation } from '../../lib/types'
import { checkoutKindOf, leafOf } from '../../lib/whereForm'

/**
 * What the rows of Session details say about the checkout (spec
 * 2026-12-31-phone-session-details-design; canvas `Feature - Phone session
 * header` 89c). Pure; `SessionDetailsSheet` draws them.
 */

/** Under the branch: which checkout it is in — "worktree settings-store", "main checkout". */
export function checkoutText(git: GitLocation, cwd: string, setup: { standIn: boolean } | null): string {
  if (setup) return checkoutKindOf(git, setup.standIn)?.sub === 'not started' ? 'the session never started' : 'worktree being set up'
  const where = git.worktree ? `worktree ${leafOf(cwd)}` : 'main checkout'
  return git.detached ? `${where}, detached HEAD` : where
}

export interface ChangesFact {
  /** Null when nothing changed. */
  total: { added: string; removed: string } | null
  sub: string
}

/** All the branch's changes, and under them what they are counted against and how much is not committed. */
export function changesFact(lines: BranchLines): ChangesFact {
  const [first, open] = lineGroups(lines, 'split')
  const against = lines.parent === null ? null : `against ${lines.parent}`
  if (!first) return { total: null, sub: against ?? 'everything is committed' }
  const total = { added: addedText(first.added), removed: removedText(first.removed) }
  // Without a parent there is nothing to compare commits with (the default branch, a detached HEAD).
  if (against === null) return { total, sub: 'not committed' }
  if (!open) return { total, sub: against }
  const all = open.added === first.added && open.removed === first.removed
  return { total, sub: `${against}, ${all ? '' : `${addedText(open.added)} ${removedText(open.removed)} `}not committed` }
}

/** "open, approved, checks 8 passed · 3 running": a part the pull request does not have is left out. */
export function prText(pr: BranchPr): string {
  return [prStateText(pr), pr.review && prReviewText(pr), pr.checks && `checks ${prChecksText(pr)}`].filter(Boolean).join(', ')
}

/** A sentence's first letter raised: the armed words are written for the middle of a line. */
export function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
