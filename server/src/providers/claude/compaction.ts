import { isCompactCommand } from '@orbital/shared/compaction';
import { compactSummaryText, markFromSdkBoundary } from '../../transcript/compaction.js';
import type { ChatMessage } from '../../types.js';
import type { DriverEvent, SimulatedCompactionOutcome } from '../types.js';

/**
 * Whether a compaction was the user's `/compact`: the turn it runs in was
 * started by that command, with or without arguments. Everything else —
 * including a compaction in a turn the CLI started by itself — is `auto`.
 */
export function compactTriggerOf(turnPrompt: string | null): 'manual' | 'auto' {
  return turnPrompt !== null && isCompactCommand(turnPrompt) ? 'manual' : 'auto';
}

/**
 * The synthetic user frame carrying a compaction's summary. The SDK stream
 * marks it `isSynthetic` (the transcript's `isCompactSummary` does not
 * cross), and its body is a plain string — which the harness's other
 * synthetic frames, block arrays, are not.
 */
function isCompactSummaryFrame(msg: any): boolean {
  if (msg?.type !== 'user' || msg.parent_tool_use_id != null) return false;
  if (msg.isCompactSummary === true) return true;
  return msg.isSynthetic === true && typeof msg.message?.content === 'string';
}

/** The simulation's stand-ins for what a real compaction would report. */
const SIMULATED_PRE_TOKENS = 150_000;
const SIMULATED_COMPACT_ERROR = 'Simulated: API Error 529 · Overloaded';
const SIMULATED_SUMMARY =
  'Simulated compaction summary.\n\nGoal: exercise the compaction UI.\nNext: carry on from here.';

/** Reads one session's compactions off the stream: the status pair, the boundary and the summary after it. */
export class CompactionReader {
  /** The compaction running now. Cleared by its end and by the turn ending. */
  private running: { startedAt: number; trigger: 'manual' | 'auto' } | null = null;
  /** The last successful compaction's measured duration, for its boundary. */
  private measuredMs: number | null = null;
  /** A compaction mark waiting for the summary frame that follows it. */
  private held: ChatMessage | null = null;

  constructor(private deps: {
    turnPrompt: () => string | null;
    newRowId: () => string;
    emit: (event: Extract<DriverEvent, { type: 'compaction' | 'notice' }>) => void;
  }) {}

  /**
   * A compaction's mark waits one message for its summary frame. That frame
   * completes it; anything else publishes it as it is, ahead of itself.
   * True when `msg` was the summary, and is dealt with.
   */
  beforeFrame(msg: any): boolean {
    if (!this.held) return false;
    if (isCompactSummaryFrame(msg)) {
      const summary = compactSummaryText(msg.message?.content);
      if (summary && this.held.compaction) this.held.compaction.summary = summary;
      this.releaseHeld();
      // Nothing else to do with it: `sdkToChatMessages` drops a synthetic
      // frame, and it is not a turn edge — the compaction ran inside one.
      return true;
    }
    if (!(msg.type === 'system' && msg.subtype === 'status')) this.releaseHeld();
    return false;
  }

  /** Hands on the mark waiting for its summary, if any. */
  releaseHeld(): void {
    const row = this.held;
    if (!row) return;
    this.held = null;
    this.deps.emit({ type: 'notice', row });
  }

  /**
   * The CLI's `system/status` messages, of which only a compaction's two
   * edges mean anything here (spec 2026-09-28-context-compaction-design §
   * Live state). `requesting`, and a bare `null` with no `compact_result`,
   * are ignored.
   */
  onStatus(msg: any): void {
    if (msg.status === 'compacting') {
      if (this.running) return;
      this.running = { startedAt: Date.now(), trigger: compactTriggerOf(this.deps.turnPrompt()) };
      this.measuredMs = null;
      this.deps.emit({ type: 'compaction', step: 'started', at: this.running.startedAt, trigger: this.running.trigger });
      return;
    }
    const result = msg.compact_result;
    if (result !== 'success' && result !== 'failed') return;
    const started = this.running;
    this.running = null;
    const durationMs = started ? Date.now() - started.startedAt : null;
    if (result === 'success') {
      // Kept for the boundary that follows, in case it carries no duration.
      this.measuredMs = durationMs;
      this.deps.emit({ type: 'compaction', step: 'succeeded', sizes: null });
      return;
    }
    this.deps.emit({
      type: 'compaction', step: 'failed',
      error: typeof msg.compact_error === 'string' && msg.compact_error.trim() ? msg.compact_error : null,
      // A failure reports no trigger, so it is Orbital's own attribution.
      trigger: started?.trigger ?? compactTriggerOf(this.deps.turnPrompt()),
      durationMs,
    });
  }

  /**
   * The mark (spec 2026-09-28-context-compaction-design § Success). The
   * measured duration is the fallback for a boundary without `duration_ms`:
   * the status pair when it arrived first, or the time since `compacting`
   * when the boundary is what ends it.
   */
  onBoundary(msg: any): void {
    const measuredMs = this.measuredMs ?? (this.running ? Date.now() - this.running.startedAt : null);
    const mark = markFromSdkBoundary(msg, { measuredMs, fallbackTrigger: this.running?.trigger });
    this.measuredMs = null;
    this.running = null;
    this.held = {
      id: this.deps.newRowId(),
      role: 'compaction',
      timestamp: new Date().toISOString(),
      ...(typeof msg.uuid === 'string' ? { uuid: msg.uuid as string } : {}),
      compaction: mark,
    };
    // Also when the status message already said so: the status messages
    // sit behind a CLI flag, and the boundary must stand on its own.
    this.deps.emit({ type: 'compaction', step: 'succeeded', sizes: { preTokens: mark.preTokens, postTokens: mark.postTokens } });
  }

  /** A compaction never outlives the turn it ran in. */
  turnEnded(): void {
    this.running = null;
  }

  /**
   * Plays a compaction with fake SDK messages, for the dev route (spec
   * 2026-09-28-context-compaction-design § Dev simulation). `feed` takes them
   * where the CLI's own would go, and nothing reaches the CLI. `preTokens` is
   * the context reading it starts from.
   */
  async simulate(
    feed: (msg: Record<string, unknown>) => Promise<void>,
    outcome: SimulatedCompactionOutcome,
    seconds: number,
    preTokens: number | null,
  ): Promise<void> {
    await feed({ type: 'system', subtype: 'status', status: 'compacting' });
    const trigger = this.running?.trigger ?? 'auto';
    const before = preTokens ?? SIMULATED_PRE_TOKENS;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds) * 1000).unref?.());
    if (outcome === 'failed' || outcome === 'failed_no_error') {
      await feed({
        type: 'system', subtype: 'status', status: null, compact_result: 'failed',
        ...(outcome === 'failed' ? { compact_error: SIMULATED_COMPACT_ERROR } : {}),
      });
      return;
    }
    await feed({ type: 'system', subtype: 'status', status: null, compact_result: 'success' });
    // `success_no_post_tokens` also drops the duration, so the measured
    // fallback is exercised too.
    const full = outcome === 'success';
    await feed({
      type: 'system', subtype: 'compact_boundary',
      compact_metadata: {
        trigger,
        pre_tokens: before,
        ...(full ? { post_tokens: Math.round(before * 0.12), duration_ms: Math.round(seconds * 1000) } : {}),
      },
    });
    await feed({
      type: 'user', parent_tool_use_id: null, isSynthetic: true,
      message: { role: 'user', content: SIMULATED_SUMMARY },
    });
  }
}
