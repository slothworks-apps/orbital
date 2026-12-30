/**
 * What a finished session has handed over: the pull request of the branch it
 * works on, and what that pull request does not have yet (spec
 * 2026-12-30-done-says-pull-request-design). A label on DONE, never a status
 * of its own (ADR what-a-session-waits-for-is-a-label).
 *
 * Here because three places word it: the web, the phone and the notifier.
 */

/** Settings → Appearance → the pull request beside DONE; read as `=== 'true'`. */
export const DELIVERY_SETTING = 'state_pull_request';

/** A closed pull request delivers nothing, so it is none of these. */
export type DeliveryPrState = 'open' | 'draft' | 'merged';

/** `ApiSession.delivery`. Absent: switched off, not DONE, or no pull request. */
export interface SessionDelivery {
  pr: DeliveryPrState;
  number: number;
  /** Changed and untracked files in the working tree. */
  uncommittedFiles: number;
  /** Commits on the branch that the pull request does not have. */
  missingCommits: number;
}

const WORDS: Record<DeliveryPrState, string> = { open: 'PR', draft: 'Draft', merged: 'Merged' };

/** Whether something in the working tree is not in the pull request. */
function hasChanges(d: SessionDelivery): boolean {
  return d.uncommittedFiles > 0 || d.missingCommits > 0;
}

/**
 * What follows "Done": `PR`, `Draft`, `Merged`, with ` + changes` when the
 * pull request lacks something. Null for none, and for a state a newer Mac
 * may send that this build does not know.
 */
export function deliveryWord(d: SessionDelivery | null | undefined): string | null {
  const word = d ? WORDS[d.pr] : undefined;
  return d && word ? `${word}${hasChanges(d) ? ' + changes' : ''}` : null;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The same in full, for a tooltip: `Pull request #12, open` and what it lacks. */
export function deliveryDetail(d: SessionDelivery): { title: string; description: string } {
  const lacks = [
    d.uncommittedFiles > 0 ? count(d.uncommittedFiles, 'uncommitted file') : '',
    d.missingCommits > 0 ? `${count(d.missingCommits, 'commit')} not in the pull request` : '',
  ].filter(Boolean);
  return {
    title: `Pull request #${d.number}, ${d.pr}`,
    description: lacks.length > 0 ? `${lacks.join(' · ')}.` : 'Everything here is in it.',
  };
}
