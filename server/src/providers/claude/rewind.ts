/**
 * How the CLI words a truncating resume it will not do: the
 * `--resume-drops-turn` guard refusing the range, and a fork point it cannot
 * load (one before the newest compaction). Both arrive as the `errors[0]` of
 * an `error_during_execution` result before `system/init`, and the query's
 * iterator then throws the same text (spec § Verification).
 */
export const REWIND_REFUSAL_PREFIXES = [
  'Resume rejected by --resume-drops-turn:',
  'No message found with message.uuid of:',
] as const;

/** The refusal text when `text` is one of the CLI's rewind refusals, else null. */
export function rewindRefusal(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const at = Math.min(
    ...REWIND_REFUSAL_PREFIXES.map((p) => text.indexOf(p)).filter((i) => i >= 0),
  );
  return Number.isFinite(at) ? text.slice(at).trim() : null;
}
