import type { DriverDelta } from '../providers/types.js';

/**
 * How long the runner holds a row's streamed text before publishing it as
 * one `delta`. Bounds the wire and the transcript's re-renders to a few per
 * second per row whatever the token rate; the block's end and any complete
 * message flush it at once (spec: 2026-09-24-streaming-output-design § 2).
 */
export const STREAM_FLUSH_MS = 50;

/** Text of one loop's message being streamed, received since its rows' last publish. */
interface Pending {
  /** By row id, in the order the rows began. */
  rows: Map<string, DriverDelta>;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Holds what one session streams between two publishes. The main loop
 * (`agent` null) and every running subagent are held apart, because agents
 * run side by side and one's complete message must not flush another's.
 */
export class DeltaPacer {
  private loops = new Map<string | null, Pending>();

  constructor(private publish: (delta: DriverDelta) => void) {}

  add(delta: DriverDelta): void {
    const { agent, id } = delta;
    let loop = this.loops.get(agent);
    if (!loop) this.loops.set(agent, (loop = { rows: new Map(), timer: null }));
    const pending = loop.rows.get(id);
    if (pending) pending.text += delta.text;
    else loop.rows.set(id, { ...delta });
    if (loop.timer) return;
    loop.timer = setTimeout(() => this.flush(agent), STREAM_FLUSH_MS);
    (loop.timer as unknown as { unref?: () => void }).unref?.();
  }

  /** Publishes every row's pending text as one delta each, and clears it. */
  flush(agent: string | null): void {
    const loop = this.loops.get(agent);
    if (!loop) return;
    this.loops.delete(agent);
    if (loop.timer) clearTimeout(loop.timer);
    for (const delta of loop.rows.values()) this.publish(delta);
  }

  /** Drops what is held: a flush after the session is let go would publish for a session nobody holds. */
  dispose(): void {
    for (const loop of this.loops.values()) if (loop.timer) clearTimeout(loop.timer);
    this.loops.clear();
  }
}
