import type { UserTurn } from '../types.js';

/** What the SDK takes as `prompt`: the user's messages, handed over as it asks for them. */
export class InputStream {
  /** The SDK's reads still waiting for a message. */
  private readers: Array<(msg: unknown) => void> = [];
  /** Messages it has not read yet; `null` closes the stream. */
  private unread: unknown[] = [];

  push(msg: unknown): void {
    const reader = this.readers.shift();
    if (reader) reader(msg);
    else this.unread.push(msg);
  }

  end(): void {
    this.push(null);
  }

  async *messages(): AsyncGenerator<unknown> {
    while (true) {
      const msg = await new Promise<unknown>((resolve) => {
        if (this.unread.length) resolve(this.unread.shift());
        else this.readers.push(resolve);
      });
      if (msg === null) return;
      yield msg;
    }
  }
}

/**
 * One SDK user message. Images first, then the text — the order the model
 * reads them in, and the order the composer shows them in (chips above the
 * field).
 */
export function userMessage(sessionId: string, { text, images, uuid }: UserTurn): unknown {
  return {
    type: 'user',
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        ...images.map(({ mediaType, base64 }) => ({
          type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 },
        })),
        ...(text ? [{ type: 'text', text }] : []),
      ],
    },
    // The CLI writes the entry under this uuid, so the turn can be named as
    // a rewind target before the file is read again (spec
    // 2026-09-29-rewind-design § Ids).
    ...(uuid ? { uuid } : {}),
  };
}
