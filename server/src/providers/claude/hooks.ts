import { STOP_HOOK_EVENT } from '@orbital/shared/hookNotice';
import { TOOL_HOOK_EVENTS, configuredHookCommands, hookMatchQuery, hookSettingsSources } from '../../runner/hookCommand.js';
import type { Hold, HoldNotice } from '../types.js';

/**
 * How long a hook runs before the transcript says so (canvas `Feature - Stop
 * hook` TIMING). A hook that ends sooner — most do, in milliseconds — would
 * only flash a row under every answer and every tool call (why-orbital →
 * Nothing blinks). For the main loop's `Stop` hooks it is also when an
 * interrupt starts to cancel the hooks rather than stop the turn: before it,
 * a hook that has already finished may not have said so yet, and the
 * interrupt would land on whatever runs next (spec
 * 2026-10-31-message-beats-stop-hook-design).
 */
export const HOOK_NOTICE_AFTER_MS = 2_000;

/** The SDK's hook lifecycle messages, sent because the driver asks for them (`includeHookEvents`). */
export const HOOK_EVENT_SUBTYPES: ReadonlySet<string> = new Set(['hook_started', 'hook_progress', 'hook_response']);

/** A hook the CLI runs now, as its `hook_started` named it. */
interface RunningHook {
  event: string;
  /** What it was matched against: the tool, for the events that run per tool call (`hookMatchQuery`). */
  query: string | null;
  /** The event and what it matched, together: the hooks one row names. */
  kind: string;
  startedAt: number;
}

/** `RunningHook.kind`. */
function hookKind(event: string, query: string | null): string {
  return `${event}:${query ?? ''}`;
}

/**
 * The hooks one session's CLI runs now, told to the runner as a `Hold`: the
 * main loop's `Stop` hooks hold the turn, any other only has a row to show.
 */
export class SessionHooks {
  /**
   * Every hook running now, of any event, by `hook_id`: what the live row
   * names. The `Stop` ones are in `stop` as well. Emptied by each hook's
   * `hook_response`, the turn's end and an interrupt.
   */
  private running = new Map<string, RunningHook>();
  /**
   * The main loop's `Stop` hooks running now, by `hook_id` — the CLI runs
   * them after the turn's last answer and before its `result`, and a message
   * sent meanwhile waits behind them (spec
   * 2026-10-31-message-beats-stop-hook-design). Emptied by each hook's
   * `hook_response`, the main loop's next answer, the turn's end and an
   * interrupt.
   */
  private stop = new Set<string>();
  /**
   * How many hooks of each kind (`RunningHook.kind`) started since none of
   * that kind ran: what the settings must configure for the row to name
   * their commands.
   */
  private runs = new Map<string, number>();
  /** Fires when the next running hook will have run for `HOOK_NOTICE_AFTER_MS`, at `due`. */
  private timer: { timer: ReturnType<typeof setTimeout>; due: number } | null = null;
  /** The id of the notice that is up, or null: every change of it goes out under the one id. */
  private noticeId: string | null = null;
  /** Whether the last report said something was running. */
  private reported = false;
  /**
   * A Stop hook of this turn was cancelled: the CLI's interrupt marker that
   * follows reads "Stop hook cancelled". Consumed by the next main-loop frame.
   */
  private cancelled = false;

  constructor(private deps: {
    cwd: string;
    /** The Claude directory whose `settings.json` the CLI reads hooks from, beside the project's (`hookCommand`). */
    claudeDir: string;
    noticeAfterMs?: number;
    newNoticeId: () => string;
    report: (hold: Hold | null) => void;
  }) {}

  /**
   * One hook lifecycle message. Every hook is kept for the live row
   * (`running`); the main loop's `Stop` hooks are kept apart as well, for the
   * message that waits behind them and for Cancel (`stop`). A subagent's end
   * runs `SubagentStop`, which is not one of them, and the events carry no
   * agent: a subagent's other hooks feed the row as the main loop's do, but
   * never a `Stop` row.
   */
  onEvent(msg: any): void {
    if (typeof msg.hook_id !== 'string' || typeof msg.hook_event !== 'string') return;
    const stop = msg.hook_event === STOP_HOOK_EVENT;
    if (msg.subtype === 'hook_started') {
      const query = stop ? null : hookMatchQuery(msg.hook_name, msg.hook_event);
      const kind = hookKind(msg.hook_event, query);
      const running = [...this.running.values()].some((h) => h.kind === kind);
      this.runs.set(kind, (running ? (this.runs.get(kind) ?? 0) : 0) + 1);
      this.running.set(msg.hook_id, { event: msg.hook_event, query, kind, startedAt: Date.now() });
      if (stop) this.stop.add(msg.hook_id);
      this.refresh();
      return;
    }
    if (msg.subtype !== 'hook_response') return;
    this.running.delete(msg.hook_id);
    if (stop) {
      // Also for a hook already let go of: a cancel forgets them once its
      // interrupt went through, and the CLI's answer can come either side of it.
      if (msg.outcome === 'cancelled') this.cancelled = true;
      this.stop.delete(msg.hook_id);
    }
    // What it names, and its count, follow the hooks still running.
    this.refresh();
  }

  /** Forgets the running Stop hooks, and the row moves on to whatever else runs, or goes. */
  endStop(): void {
    for (const id of this.stop) this.running.delete(id);
    this.stop.clear();
    this.refresh();
  }

  /** Forgets every running hook, Stop or not, and takes their notice down. */
  endAll(): void {
    this.running.clear();
    this.stop.clear();
    this.refresh();
  }

  /** The user interrupted the turn: a Stop hook they stopped reads as one (`cancelled`). */
  interrupted(): void {
    if (this.stop.size > 0) this.cancelled = true;
    this.endAll();
  }

  /** The id of the notice that is up: what a cancel names, so that it never reaches past it. */
  get notice(): string | null {
    return this.noticeId;
  }

  /** The user cancelled the Stop hooks, and the CLI took it. */
  cancelStop(): void {
    this.cancelled = true;
    this.endStop();
  }

  /** Whether a Stop hook was cancelled since this was last asked. */
  takeCancelled(): boolean {
    const { cancelled } = this;
    this.cancelled = false;
    return cancelled;
  }

  /** The session is let go. Nothing is reported: a client reading it again finds no turn and so no hook. */
  dispose(): void {
    if (this.timer) clearTimeout(this.timer.timer);
    this.timer = null;
    this.running.clear();
    this.stop.clear();
  }

  /**
   * Keeps the live notice in step with the hooks running now: up for the
   * hooks of one kind once they have run for `HOOK_NOTICE_AFTER_MS`,
   * reported again as they change, down when none such runs — and a timer for
   * the next hook to come of age.
   */
  private refresh(): void {
    if (this.running.size === 0) this.runs.clear();
    const now = Date.now();
    const hook = this.describe(now);
    if (hook) this.noticeId ??= this.deps.newNoticeId();
    else this.noticeId = null;
    const holds = this.running.size > 0;
    if (holds || this.reported) {
      this.reported = holds;
      this.deps.report(holds
        ? { turn: this.stop.size > 0, notice: hook && this.noticeId !== null ? { id: this.noticeId, hook } : null }
        : null);
    }
    this.armTimer(now);
  }

  private get noticeAfterMs(): number {
    return this.deps.noticeAfterMs ?? HOOK_NOTICE_AFTER_MS;
  }

  /** Times the next hook to have run for `HOOK_NOTICE_AFTER_MS`, if any is still younger. */
  private armTimer(now: number): void {
    let due = Infinity;
    for (const h of this.running.values()) {
      const at = h.startedAt + this.noticeAfterMs;
      if (at > now && at < due) due = at;
    }
    if (this.timer?.due === due) return;
    if (this.timer) clearTimeout(this.timer.timer);
    this.timer = null;
    if (due === Infinity) return;
    const timer = setTimeout(() => {
      this.timer = null;
      this.refresh();
    }, due - now);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.timer = { timer, due };
  }

  /**
   * What the row says about the hooks running now, or null while none has
   * run long enough to show. The main loop's `Stop` hooks, once the oldest
   * of them has, come first: they are what the turn waits on, and the only
   * ones a Cancel may stop — a `Stop` hook younger than the delay never
   * borrows a row another kind raised. Otherwise the oldest kind of age, with
   * the ones of its kind beside it.
   */
  private describe(now: number): HoldNotice['hook'] | null {
    const ofAge = (startedAt: number) => now - startedAt >= this.noticeAfterMs;
    const oldestBy = new Map<string, RunningHook>();
    const counts = new Map<string, number>();
    for (const h of this.running.values()) {
      counts.set(h.kind, (counts.get(h.kind) ?? 0) + 1);
      const held = oldestBy.get(h.kind);
      if (!held || h.startedAt < held.startedAt) oldestBy.set(h.kind, h);
    }
    const stopKind = hookKind(STOP_HOOK_EVENT, null);
    const stop = oldestBy.get(stopKind);
    let shown: RunningHook | undefined = stop && ofAge(stop.startedAt) ? stop : undefined;
    if (!shown) {
      for (const h of oldestBy.values()) {
        if (h.kind === stopKind || !ofAge(h.startedAt)) continue;
        if (!shown || h.startedAt < shown.startedAt) shown = h;
      }
    }
    if (!shown) return null;
    const count = counts.get(shown.kind) ?? 0;
    const started = this.runs.get(shown.kind) ?? count;
    // Named only while every hook of the run still runs and the settings
    // configure exactly that many: one a plugin or a policy added, or one an
    // `if` skipped, would make the counts differ.
    const configured = count === started
      ? configuredHookCommands(hookSettingsSources(this.deps.cwd, this.deps.claudeDir), shown.event, shown.query)
      : null;
    return {
      event: shown.event,
      ...(shown.query !== null && TOOL_HOOK_EVENTS.has(shown.event) ? { tool: shown.query } : {}),
      ...(configured !== null && configured.length > 0 && configured.length === started ? { commands: configured } : {}),
      count,
      cancellable: shown.kind === stopKind,
    };
  }
}
