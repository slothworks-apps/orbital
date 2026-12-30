/**
 * How long a hook runs before the transcript says so (canvas `Feature - Stop
 * hook` TIMING). A hook that ends sooner — most do, in milliseconds — would
 * only flash a row under every answer and every tool call (why-orbital →
 * Nothing blinks). For the main loop's `Stop` hooks of Claude it is also when an
 * interrupt starts to cancel the hooks rather than stop the turn: before it,
 * a hook that has already finished may not have said so yet, and the
 * interrupt would land on whatever runs next (spec
 * 2026-10-31-message-beats-stop-hook-design).
 */
export const HOOK_NOTICE_AFTER_MS = 2_000;
