import { toolActionOf } from '@orbital/shared/toolActions';
import type { ImageWriter } from '../../images/store.js';
import { imageRefOf, questionAnswersOf, splitUserText, toolResultParts } from '../../transcript/parser.js';
import type { ChatMessage } from '../../types.js';

/**
 * Converts one SDK message into zero or more ChatMessages.
 * `nextSeq` must return a monotonically increasing number per call — callers
 * (Runner) bind it to a per-instance counter so ids can't collide when two
 * messages land in the same millisecond with the same block index.
 *
 * `idFor` lets the caller hand a `text` or `thinking` block an id it already
 * published under — the row its stream filled — so the complete block
 * replaces the streamed one in the client instead of landing beside it
 * (adr: streamed-text-rides-as-offset-deltas-on-the-rows-id). Answering
 * `undefined` mints a fresh id as before.
 */
export function sdkToChatMessages(
  sdkMsg: any,
  nextSeq: () => number,
  images?: ImageWriter,
  idFor?: (block: { type: 'text' | 'thinking'; text: string }) => string | undefined,
): ChatMessage[] {
  // `isSynthetic` is how the SDK stream carries the transcript's `isMeta`:
  // the CLI stamps it on a user frame that is `isMeta`,
  // `isVisibleInTranscriptOnly` or `isCompactSummary` — the harness speaking,
  // not the human. Dropped here for the same reason `entriesToMessages`
  // drops `isMeta` entries, so a Read of an image does not leave an
  // `[Image: original …]` bubble on either path. The compact summary is a
  // string body, which this function never rendered anyway.
  if (sdkMsg.type === 'user' && sdkMsg.isSynthetic === true) return [];
  const content = sdkMsg.message?.content;
  if (!Array.isArray(content)) return [];
  const model = typeof sdkMsg.message?.model === 'string' ? sdkMsg.message.model : undefined;
  // Stamped once per frame, not per block: every message this call emits
  // was published in the same instant. The SDK frame's own timestamp wins
  // when it has one; otherwise this is the only record of when it landed,
  // so a tool row's duration (a later task) has something to subtract.
  const timestamp = typeof sdkMsg.timestamp === 'string' ? sdkMsg.timestamp : new Date().toISOString();
  // The frame's own uuid is the transcript entry's (verified, spec
  // 2026-09-29-rewind-design § Ids), so a live row names the same entry its
  // reloaded twin does.
  const uuid = typeof sdkMsg.uuid === 'string' ? { uuid: sdkMsg.uuid as string } : {};
  const out: ChatMessage[] = [];
  content.forEach((block: any, i: number) => {
    const id = `${sdkMsg.session_id}:${nextSeq()}:${i}`;
    if (block.type === 'text' && block.text?.trim()) {
      if (sdkMsg.type === 'user') {
        // Same split as the indexed path (`entriesToMessages`) — a live
        // command expansion must fold identically to a reloaded one.
        const split = splitUserText(block.text);
        out.push({ id, role: 'user', text: split.text, ...(split.command ? { command: split.command } : {}), timestamp, ...uuid });
      } else {
        const streamed = idFor?.({ type: 'text', text: block.text });
        out.push({ id: streamed ?? id, role: 'assistant', text: block.text, model, timestamp, ...uuid });
      }
    } else if (block.type === 'thinking') {
      // The SDK carries the reasoning text in `thinking`, not `text` — the
      // field text blocks use. A thinking block with only a signature and
      // no text (real transcripts have these) is not a message, same as
      // the text branch above skips empty text.
      //
      // `typeof` first, matching the indexed path (`entriesToMessages` in
      // `transcript/parser.ts`): `block` is `any` off the stream, and a
      // non-string `thinking` would throw on `.trim()` inside `pump()`'s
      // `for await`, where the catch logs a warning and then calls
      // `release()` — one malformed frame would stop the whole session.
      if (typeof block.thinking === 'string' && block.thinking.trim()) {
        const streamed = idFor?.({ type: 'thinking', text: block.thinking });
        out.push({ id: streamed ?? id, role: 'thinking', text: block.thinking, model, timestamp, ...uuid });
      }
    } else if (block.type === 'tool_use') {
      // The model rides tool calls too, as it does on the indexed path: a
      // subagent that only reads and searches would otherwise name no model
      // until its closing text.
      out.push({
        id, role: 'tool_use', toolName: block.name, toolInput: block.input, action: toolActionOf(block.name, block.input),
        toolUseId: block.id, model, timestamp, ...uuid,
      });
    } else if (block.type === 'tool_result') {
      const parts = toolResultParts(block.content ?? '', images);
      // The frame's `tool_use_result` is the transcript entry's
      // `toolUseResult`, read the same way as `entriesToMessages` reads it.
      const answers = questionAnswersOf(sdkMsg.tool_use_result);
      out.push({
        id, role: 'tool_result', toolUseId: block.tool_use_id,
        text: parts.text,
        ...(parts.images.length ? { images: parts.images } : {}),
        ...(block.is_error === true ? { isError: true } : {}),
        ...(answers ? { answers } : {}),
        timestamp,
        ...uuid,
      });
    } else if (block.type === 'image') {
      const entry = imageRefOf(block, images);
      if (entry) out.push({ id, role: sdkMsg.type === 'user' ? 'user' : 'assistant', images: [entry], timestamp, ...uuid });
    }
  });
  return out;
}
