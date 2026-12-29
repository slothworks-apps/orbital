/**
 * Whether a compaction was the user's `/compact`: the turn it runs in was
 * started by that command, with or without arguments. Everything else —
 * including a compaction in a turn the CLI started by itself — is `auto`.
 */
export function compactTriggerOf(turnPrompt: string | null): 'manual' | 'auto' {
  return turnPrompt !== null && /^\/compact(\s|$)/.test(turnPrompt.trim()) ? 'manual' : 'auto';
}

/**
 * The synthetic user frame carrying a compaction's summary. The SDK stream
 * marks it `isSynthetic` (the transcript's `isCompactSummary` does not
 * cross), and its body is a plain string — which the harness's other
 * synthetic frames, block arrays, are not.
 */
export function isCompactSummaryFrame(msg: any): boolean {
  if (msg?.type !== 'user' || msg.parent_tool_use_id != null) return false;
  if (msg.isCompactSummary === true) return true;
  return msg.isSynthetic === true && typeof msg.message?.content === 'string';
}
