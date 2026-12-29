import type { DriverEvent } from '../types.js';
import { hookNoticeRow } from './items.js';
import type { HookRun } from './protocol.js';

/** How long a hook runs before its live row is up, as in every provider's sessions: one that ends sooner would only flash it. */
const HOOK_NOTICE_AFTER_MS = 2_000;

/** How a hook that did not simply let the turn go on is said to have ended. */
const ENDED: Record<string, string> = { blocked: 'blocked', failed: 'failed', stopped: 'stopped the turn' };

/** What a hook says that is for the user. The rest is for the model, or for nobody. */
const FOR_THE_USER = new Set(['warning', 'error', 'stop', 'feedback']);

/**
 * The hooks the session's turn waits for, as the live row that names the one
 * running long, and what they had to say. Codex can cancel none of them, so
 * the row offers nothing.
 */
export class Hooks {
  private readonly running = new Map<string, { run: HookRun; since: number }>();
  /** The words already shown in this turn: Codex tells some of them twice. */
  private readonly said = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  /** The live row, by its id, and the event it names. */
  private shown: { id: string; event: string; count: number } | null = null;

  constructor(
    private readonly emit: (event: Extract<DriverEvent, { type: 'held' | 'notice' }>) => void,
    private readonly newId: () => string,
    private readonly now: () => string,
  ) {}

  started(run: HookRun): void {
    if (!run.waitedFor) return;
    this.running.set(run.id, { run, since: Date.now() });
    this.show();
  }

  completed(run: HookRun): void {
    if (this.running.delete(run.id)) this.show();
    const texts = run.says.filter(({ kind }) => FOR_THE_USER.has(kind)).map(({ text }) => text);
    const how = ENDED[run.status];
    if (texts.length === 0 && how === undefined) return;
    const text = texts.filter((it) => this.isNew(it)).join('\n');
    // All of it was said already.
    if (text === '' && texts.length > 0) return;
    this.emit({ type: 'notice', row: hookNoticeRow(this.newId(), run.event, how ?? null, text, this.now()) });
  }

  /** Whether these words of a hook were not shown yet in this turn. */
  isNew(text: string): boolean {
    if (this.said.has(text)) return false;
    this.said.add(text);
    return true;
  }

  /** Nothing outlives the turn. */
  clear(): void {
    this.running.clear();
    this.said.clear();
    this.show();
  }

  /** The row names the event that has run the longest, once it has run long enough not to only flash. */
  private show(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const oldest = [...this.running.values()].sort((a, b) => a.since - b.since)[0];
    if (!oldest) {
      if (this.shown) this.emit({ type: 'held', hold: null });
      this.shown = null;
      return;
    }
    const wait = oldest.since + HOOK_NOTICE_AFTER_MS - Date.now();
    if (wait > 0) {
      if (this.shown) this.emit({ type: 'held', hold: null });
      this.shown = null;
      this.timer = setTimeout(() => this.show(), wait);
      this.timer.unref();
      return;
    }
    const { event } = oldest.run;
    const count = [...this.running.values()].filter(({ run }) => run.event === event).length;
    if (this.shown?.event === event && this.shown.count === count) return;
    this.shown = { id: this.shown?.event === event ? this.shown.id : this.newId(), event, count };
    this.emit({ type: 'held', hold: { turn: false, notice: { id: this.shown.id, hook: { event, count, cancellable: false } } } });
  }
}
