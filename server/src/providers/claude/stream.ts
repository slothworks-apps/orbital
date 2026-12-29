import type { DriverDelta, DriverStream } from '../types.js';

/** One text or thinking block being streamed: the row the client is filling. */
interface StreamRow {
  id: string;
  role: 'assistant' | 'thinking';
  /** Everything received for the block so far. */
  text: string;
}

/**
 * The assistant message one loop is streaming right now — what its
 * `SDKPartialAssistantMessage` frames are folded into. The main loop has one
 * and every running subagent has its own, because agents run side by side and
 * their block indexes collide. Opened at `message_start`, rows are claimed by
 * the complete blocks that follow the stream (`idFor`), and whatever is left
 * is dropped at the next `message_start` of the same loop
 * (spec: 2026-09-24-streaming-output-design § 3).
 */
interface StreamState {
  /** The API message id, `event.message.id` at `message_start`. */
  messageId: string;
  model?: string;
  /** Rows by content block index; a row leaves when a complete block claims it. */
  rows: Map<number, StreamRow>;
  /** `message_stop` has been seen: no row will be added any more. */
  stopped: boolean;
}

/** Folds one session's `stream_event` frames into rows and the deltas that fill them. */
export class StreamFold {
  /**
   * By the `parent_tool_use_id` the frames carry, null for the main loop's. A
   * subagent's entry leaves once its message is stopped and every row has
   * been claimed, so a finished agent does not hold one for the session's
   * lifetime.
   */
  private loops = new Map<string | null, StreamState>();

  constructor(
    private newRowId: (index: number) => string,
    private emit: (event: DriverDelta | DriverStream) => void,
  ) {}

  /** Folds one Messages API stream event into its loop's message. */
  onEvent(event: any, agent: string | null): void {
    if (event.type === 'message_start') {
      // A new message: whatever the last one left unclaimed is stale now.
      this.loops.set(agent, {
        messageId: typeof event.message?.id === 'string' ? event.message.id : '',
        model: typeof event.message?.model === 'string' ? event.message.model : undefined,
        rows: new Map(),
        stopped: false,
      });
      this.emit({ type: 'stream', agent, at: 'start' });
      return;
    }
    const stream = this.loops.get(agent);
    if (!stream) return;
    if (event.type === 'content_block_start') {
      const kind = event.content_block?.type;
      if (kind !== 'text' && kind !== 'thinking') return;
      const index = Number(event.index);
      stream.rows.set(index, { id: this.newRowId(index), role: kind === 'text' ? 'assistant' : 'thinking', text: '' });
      return;
    }
    if (event.type === 'content_block_delta') {
      const row = stream.rows.get(Number(event.index));
      if (!row) return;
      const delta = event.delta;
      const text =
        delta?.type === 'text_delta' && typeof delta.text === 'string' ? delta.text
        : delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' ? delta.thinking
        : '';
      if (!text) return;
      const offset = row.text.length;
      row.text += text;
      this.emit({
        type: 'delta', agent, id: row.id, role: row.role, offset, text,
        ...(stream.model ? { model: stream.model } : {}),
      });
      return;
    }
    if (event.type === 'content_block_stop') {
      this.emit({ type: 'stream', agent, at: 'blockEnd' });
      return;
    }
    if (event.type === 'message_stop') {
      stream.stopped = true;
      this.emit({ type: 'stream', agent, at: 'end' });
      // The complete blocks may all have landed already; if not, the last of
      // them drops the entry (`dropClaimed`).
      this.dropClaimed(agent);
    }
  }

  /**
   * The id resolver a complete assistant frame converts with: a `text` or
   * `thinking` block whose text equals an unclaimed row of the frame's own
   * loop's stream takes that row's id, and the row leaves the stream. Text
   * equality rather than block order — the deltas concatenate to the final
   * text exactly, and one frame per block is the SDK's habit, not its
   * contract (adr: streamed-text-rides-as-offset-deltas-on-the-rows-id).
   */
  idFor(
    agent: string | null,
    msg: any,
  ): ((block: { type: 'text' | 'thinking'; text: string }) => string | undefined) | undefined {
    const stream = this.loops.get(agent);
    if (!stream || msg.type !== 'assistant' || msg.message?.id !== stream.messageId) return undefined;
    return (block) => {
      const role = block.type === 'text' ? 'assistant' : 'thinking';
      for (const [index, row] of stream.rows) {
        if (row.role === role && row.text === block.text) {
          stream.rows.delete(index);
          return row.id;
        }
      }
      return undefined;
    };
  }

  /** Lets go of a subagent's message once it is stopped and every row of it was claimed. */
  dropClaimed(agent: string | null): void {
    const stream = this.loops.get(agent);
    if (agent !== null && stream?.stopped && stream.rows.size === 0) this.loops.delete(agent);
  }
}
