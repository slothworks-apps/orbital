import { LIMITS_TOPIC } from '@orbital/shared/limits';
import { asksForHuman } from '@orbital/shared/parked';
import { PROFILE_LOGINS_TOPIC } from '@orbital/shared/profileLogins';
import {
  CLIENT_TOO_OLD, DEFAULT_PROVIDER, NO_CAPABILITIES, PROVIDERS_CAPABILITY, outdatedClientNotice, providerNameOf,
} from '@orbital/shared/providers';
import type { HelloMessage } from '@orbital/shared/remote/messages';
import { sessionOfRequest, sessionOfTopic } from '@orbital/shared/remote/segments';
import type { ApiSession } from '../api/shape.js';
import type { ChatMessage } from '../types.js';

/** What a session runs on, or null for one that is not this device's to show. */
export type SessionProvider = (sessionId: string) => { provider: string; providerName: string } | null;

type Answer = { status: number; body: unknown };

/** What a client that knows only Claude can draw of the session: its name and where it stands. */
function nameAndState(session: ApiSession): ApiSession {
  const { setup: _setup, branch: _branch, delivery: _delivery, ...rest } = session;
  return {
    ...rest,
    // Every client there is shows a terminal's session as one it only reads.
    source: 'terminal',
    model: null, resolvedModel: null, effort: null, permissionMode: null,
    contextUsedTokens: null, contextWindow: null, compactWindow: null, contextReportAt: null,
    pendingDecision: null,
    // The one way to say that it waits for the user which brings nothing to answer.
    harnessGate: asksForHuman(session) ? 'waiting' : null,
    harnessStep: null, progress: null, noteCount: null, alert: null, limitWait: null, loginWait: null, rewindPending: null,
    compacting: null, lastCompactionFailed: null, lastCompacted: null,
    awaitingSubagents: false, subagents: [], subagentCount: 0, backgroundTasks: [], backgroundTaskCount: 0, recentTools: [],
    capabilities: NO_CAPABILITIES,
  };
}

const MESSAGES = /^\/api\/sessions\/[^/?]+\/messages(?:\?|$)/;
const HARNESS = /^\/api\/sessions\/[^/?]+\/harness(?:\?|$)/;
const SESSION = /^\/api\/sessions\/[^/?]+(?:\?|$)/;

/** Whether what is told of a profile is of one that is not Claude's. */
const isAnothers = (about: unknown): boolean => {
  const provider = (about as { provider?: unknown } | null | undefined)?.provider;
  return typeof provider === 'string' && provider !== DEFAULT_PROVIDER;
};

/**
 * A phone or another device of the group from before there were providers
 * beside Claude (adr an-older-client-gets-the-name-and-the-state). It would
 * draw a session of another provider wrongly and offer what cannot be done
 * with it, so it is sent what it can already draw: the name, the state, and
 * one message that says to update.
 */
export class OutdatedClient {
  private constructor(private readonly of: SessionProvider, private readonly client: 'phone' | 'device') {}

  /** Null for a client that knows of providers. */
  static of(peer: HelloMessage, provider: SessionProvider | undefined): OutdatedClient | null {
    if (!provider || peer.capabilities?.includes(PROVIDERS_CAPABILITY)) return null;
    return new OutdatedClient(provider, peer.kind === undefined || peer.kind === 'phone' ? 'phone' : 'device');
  }

  /** A hub frame as it goes to this client, or null for one that does not. */
  frame(frame: unknown): unknown {
    const f = frame as { topic?: unknown; session?: unknown } | null;
    if (typeof f?.topic !== 'string') return frame;
    const about = sessionOfTopic(f.topic);
    if (about !== null) return this.notice(about) === null ? frame : null;
    if (f.topic === LIMITS_TOPIC) return { ...f, limits: this.body((f as { limits?: unknown }).limits) };
    if (f.topic === PROFILE_LOGINS_TOPIC && isAnothers((f as { login?: unknown }).login)) return null;
    return f.topic === 'sessions' && f.session ? { ...f, session: this.shown(f.session) } : frame;
  }

  /** The answer to a request about such a session, or null for one that is answered as any other's. */
  answer(method: string, path: string, body: unknown): Answer | null {
    const resumed = (body as { resume?: unknown } | null | undefined)?.resume;
    const id = sessionOfRequest(path) ?? (typeof resumed === 'string' ? resumed : null);
    const notice = id === null ? null : this.notice(id);
    if (notice === null) return null;
    // The phone that shipped before prints `error` as it is, and reads no `message`.
    const refusal = this.client === 'phone' ? { error: notice, code: CLIENT_TOO_OLD } : { error: CLIENT_TOO_OLD, message: notice };
    if (method !== 'GET') return { status: 422, body: refusal };
    if (MESSAGES.test(path)) {
      const row: ChatMessage = { id: `${id}:outdated-client`, role: 'assistant', text: notice };
      return { status: 200, body: { messages: new URLSearchParams(path.split('?')[1]).has('before') ? [] : [row] } };
    }
    if (HARNESS.test(path)) return { status: 200, body: { harness: null, removed: null, events: [] } };
    return SESSION.test(path) ? null : { status: 404, body: refusal };
  }

  /** The body of an answer, its sessions as this client can draw them, and only the profiles and plans of Claude: it would launch Claude in another's. */
  body(body: unknown): unknown {
    const b = body as { sessions?: unknown; session?: unknown; claudeDirs?: unknown; dirs?: unknown } | null;
    if (typeof b !== 'object' || b === null) return body;
    for (const list of ['claudeDirs', 'dirs'] as const) {
      const all = b[list];
      if (Array.isArray(all)) return { ...b, [list]: all.filter((one) => !isAnothers(one)) };
    }
    if (Array.isArray(b.sessions)) return { ...b, sessions: b.sessions.map((s) => this.shown(s)) };
    return b.session ? { ...b, session: this.shown(b.session) } : body;
  }

  /** What to say of the session in place of what is in it, or null for one on Claude. */
  notice(sessionId: string): string | null {
    const on = this.of(sessionId);
    if (on === null || on.provider === DEFAULT_PROVIDER) return null;
    return outdatedClientNotice(providerNameOf(on.provider, on.providerName), this.client);
  }

  private shown(session: unknown): unknown {
    const provider = (session as { provider?: unknown } | null)?.provider;
    return typeof provider !== 'string' || provider === DEFAULT_PROVIDER ? session : nameAndState(session as ApiSession);
  }
}
