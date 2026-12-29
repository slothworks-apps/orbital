import type { ImageWriter } from '../../images/store.js';
import type { ChatMessage } from '../../types.js';
import type { DriverEvent } from '../types.js';
import { REASONING_BREAK, rowsOf, saidBy } from './items.js';
import type { ThreadItem } from './protocol.js';

/** Text of one item as it is written. */
interface Stream {
  role: 'assistant' | 'thinking';
  text: string;
  /** Which of a reasoning's texts is shown, and its part being written. */
  source: string;
  part: number;
}

/** A command that began and is not over. */
export type OpenCommand = Extract<ThreadItem, { type: 'commandExecution' }>;

export interface LoopDeps {
  emit(event: Exclude<DriverEvent, { type: 'turnEnded' }>): void;
  images?: ImageWriter;
  now(): string;
  /** The model the turn runs on; absent or null, it is not known. */
  model?(): string | null;
}

/**
 * One thread's items as the rows of one transcript: the session's main loop,
 * or a subagent's. It knows nothing of turns, which are the session's.
 */
export class Loop {
  private readonly streams = new Map<string, Stream>();
  /** Items that began and are not over, with the turn each began in. */
  private readonly items = new Map<string, { item: ThreadItem; turnId: string | null }>();
  /** The rows of calls that are out, by id. */
  private readonly shownCalls = new Set<string>();

  /** `agent` is the call that started the subagent, by which Orbital knows its rows; null for the main loop. */
  constructor(readonly agent: string | null, private readonly deps: LoopDeps) {}

  item(id: string): ThreadItem | undefined {
    return this.items.get(id)?.item;
  }

  open(): ThreadItem[] {
    return [...this.items.values()].map(({ item }) => item);
  }

  openCommands(): OpenCommand[] {
    return this.open().filter((item) => item.type === 'commandExecution');
  }

  /** The calls that run now, as rows, by turn: the history holds none of a command until it is over. */
  openRows(): { turnId: string; rows: ChatMessage[] }[] {
    return [...this.items.values()].flatMap(({ item, turnId }) =>
      (turnId === null || !this.shownCalls.has(item.id) ? [] : [{ turnId, rows: rowsOf(item, { now: this.deps.now() }).calls }]));
  }

  shows(callId: string): boolean {
    return this.shownCalls.has(callId);
  }

  started(item: ThreadItem, turnId: string | null): void {
    if (item.type === 'agentMessage' || item.type === 'reasoning' || item.type === 'userMessage') {
      // Text that was still being written is not finished any more: Codex
      // drops it for a message that came, or for another try after a lost connection.
      this.cutStreams();
      return;
    }
    this.items.set(item.id, { item, turnId });
    // What a search looks for and what a plan says is known only once it is over.
    if (item.type === 'webSearch' || item.type === 'plan') return;
    this.showCalls(rowsOf(item, { now: this.deps.now() }).calls);
  }

  completed(item: ThreadItem): void {
    this.items.delete(item.id);
    if (item.type === 'userMessage') this.cutStreams();
    const streamed = this.streams.delete(item.id);
    const { calls, outcome } = rowsOf(item, { images: this.deps.images, now: this.deps.now() });
    this.showCalls(calls);
    if (outcome.length > 0) this.message(outcome);
    if (streamed) this.deps.emit({ type: 'stream', agent: this.agent, at: 'end' });
    this.settle(calls.map(({ id }) => id));
  }

  /** Rows of the driver's own making, in their place in this transcript. */
  message(rows: ChatMessage[]): void {
    this.deps.emit({ type: 'message', agent: this.agent, rows: saidBy(this.deps.model?.(), rows) });
  }

  /** Nothing waits for these calls any more, whether or not they have their result. */
  settle(callIds: string[]): void {
    const settled = callIds.filter((id) => this.shownCalls.delete(id));
    if (settled.length > 0 && this.agent === null) this.deps.emit({ type: 'toolCalls', opened: [], settled });
  }

  /** The turn goes on without this call, which is still running and will have its result. */
  release(callId: string): void {
    if (this.agent === null) this.deps.emit({ type: 'toolCalls', opened: [], settled: [callId] });
  }

  write(id: string, role: Stream['role'], source: string, part: number, delta: string): void {
    let stream = this.streams.get(id);
    if (!stream) {
      stream = { role, text: '', source, part };
      this.streams.set(id, stream);
      this.deps.emit({ type: 'stream', agent: this.agent, at: 'start' });
    }
    // A model that shows its reasoning sends it beside the summary; the row is one of them.
    if (stream.source !== source) return;
    const text = part !== stream.part && stream.text !== '' ? REASONING_BREAK + delta : delta;
    stream.part = part;
    this.deps.emit({ type: 'delta', agent: this.agent, id, role, offset: stream.text.length, text });
    stream.text += text;
  }

  /** What is still being written will not be finished. It stays on screen, marked, as Codex keeps none of it. */
  cutStreams(): void {
    if (this.streams.size === 0) return;
    const rows = [...this.streams].map(([id, { role, text }]): ChatMessage =>
      ({ id, role, text, timestamp: this.deps.now(), cutOff: true }));
    this.streams.clear();
    this.message(rows);
    this.deps.emit({ type: 'stream', agent: this.agent, at: 'end' });
  }

  /** What a turn cut short left open gets no end of its own, but for the commands that still run. */
  dropOpen(stillRuns: (id: string) => boolean): void {
    for (const id of [...this.items.keys()]) {
      if (stillRuns(id)) continue;
      this.items.delete(id);
      this.shownCalls.delete(id);
    }
  }

  private showCalls(rows: ChatMessage[]): void {
    const fresh = rows.filter(({ id }) => !this.shownCalls.has(id));
    if (fresh.length === 0) return;
    const opened = fresh.map(({ id }) => id);
    for (const id of opened) this.shownCalls.add(id);
    if (this.agent === null) this.deps.emit({ type: 'toolCalls', opened, settled: [] });
    this.message(fresh);
  }
}
