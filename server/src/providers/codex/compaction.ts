import type { ChatMessage, CompactionMark } from '../../types.js';
import type { DriverEvent } from '../types.js';
import { compactionRow } from './items.js';

/**
 * One session's compactions. Codex reports one as an item: the only one of a
 * turn of its own when it was asked for, or among the others when it came by
 * itself. It says no sizes, but reads the context before it and again after.
 */
export class Compactions {
  private running: { at: number; trigger: CompactionMark['trigger']; before: number | null } | null = null;
  private asked = false;

  constructor(private readonly emit: (event: Extract<DriverEvent, { type: 'compaction' | 'notice' }>) => void) {}

  /** The next one is the user's. */
  ask(): void {
    this.asked = true;
  }

  started(tokens: number | null): void {
    this.running = { at: Date.now(), trigger: this.asked ? 'manual' : 'auto', before: tokens };
    this.asked = false;
    this.emit({ type: 'compaction', step: 'started', at: this.running.at, trigger: this.running.trigger });
  }

  /** `tokens` is the last reading, taken after it where Codex took one. */
  completed(id: string, tokens: number | null, timestamp: string): ChatMessage {
    const { at, trigger, before } = this.running ?? { at: null, trigger: 'auto' as const, before: null };
    this.running = null;
    this.emit({ type: 'compaction', step: 'succeeded', sizes: { preTokens: before, postTokens: tokens } });
    const row = compactionRow(id, timestamp, {
      trigger, preTokens: before, postTokens: tokens, durationMs: at === null ? null : Date.now() - at,
    });
    this.emit({ type: 'notice', row });
    return row;
  }

  /** The turn is over. True when it failed in the middle of one, which then is what is said. */
  turnEnded(error: string | null): boolean {
    const { running } = this;
    this.running = null;
    this.asked = false;
    if (!running || error === null) return false;
    this.emit({ type: 'compaction', step: 'failed', error, trigger: running.trigger, durationMs: Date.now() - running.at });
    return true;
  }
}
