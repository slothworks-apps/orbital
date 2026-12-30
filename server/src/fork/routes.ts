/**
 * Fork and handoff (spec 2026-11-29-fork-and-handoff-design). The routes run
 * on the session's own device — the federation routes a session path there —
 * and start the new session here or on another member.
 */

import { readFileSync, rmSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import { FORK_ENABLED_KEY, FORK_INSTRUCTIONS_KEY, HANDOFF_INSTRUCTIONS_KEY } from '@orbital/shared/fork';
import { isExistingDirectory } from '../paths.js';
import { DEVICE_HEADER } from '../remote/inject.js';
import type { PermissionMode } from '../types.js';
import {
  DEFAULT_FORK_INSTRUCTIONS, DEFAULT_HANDOFF_INSTRUCTIONS, FORK_TEXT_MAX_CHARS, forkPrompt, handoffPrompt, instructionsOf,
} from './prompts.js';
import type { HandoffOutcome } from './summary.js';
import { forkInto, sessionIdOf, transcriptEntries, type TranscriptStaging } from './transcript.js';

/** What the routes need of the session they act on. */
export interface ForkSource {
  cwd: string;
  title: string;
  model: string | null;
  permissionMode: PermissionMode;
  claudeDirId: number;
  provider: string;
  effort: string | null;
  /** `terminal` for a session a CLI in a terminal holds: it forks, but is not Orbital's to end. */
  source: string;
}

type MemberAnswer = { status: number; body: unknown };

export interface ForkRouteDeps {
  settings: { get(key: string): string | null | undefined };
  selfId(): string | null;
  source(id: string): ForkSource | null;
  /** Still setting up a worktree: nothing to fork yet. */
  inSetup(id: string): boolean;
  /** Starts a session here, the original's tags on it; answers its id. */
  launch(opts: {
    from: string; cwd: string; prompt: string; permissionMode: PermissionMode; model?: string;
    claudeDirId: number; title?: string; resume?: string; forkSession?: boolean; effort?: string;
    /** A fork's copy ends before this place, from `forkPlace`. */
    before?: string;
  }): Promise<string>;
  /** The place just before one of the user's messages, or null for one a fork cannot start at. Rejects where the provider cannot be asked. */
  forkPlace(id: string, uuid: string): Promise<string | null>;
  /** Whether the provider a member's transcript starts on has this permission mode. */
  isImportedMode(mode: unknown): mode is string;
  /** Starts a session in this device's default directory from a transcript already written there. */
  launchImported(opts: { sessionId: string; cwd: string; prompt: string; permissionMode: PermissionMode; model?: string; title?: string }): Promise<string>;
  end(id: string): Promise<void>;
  /** The original of a handoff did not end; recorded for the error log. */
  endFailed(id: string, err: unknown): void;
  transcriptPathOf(id: string): string | null;
  /** Refuses a session whose provider cannot be asked. */
  writeHandoff(id: string, source: ForkSource, instructions: string): Promise<HandoffOutcome>;
  uncommittedFiles(cwd: string): Promise<number | null>;
  spawnOnMember?(machine: string, body: Record<string, unknown>): Promise<MemberAnswer>;
  /** Why a member cannot start a session on the provider, as `spawnOnMember` would answer; null when it can. */
  memberRefuses?(machine: string, provider: string): Promise<MemberAnswer | null>;
  /** Why the session cannot be forked onto another device, as a sentence in `message`; null when it can. */
  elsewhereRefusal(id: string): MemberAnswer | null;
  forkOnMember?(machine: string, transcript: Uint8Array, body: Record<string, unknown>): Promise<MemberAnswer>;
  staging: TranscriptStaging;
  /** `projects/` of the directory a fork from a member is written under: this device's default. */
  importProjectsDir(): string;
}

function optionalText(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > FORK_TEXT_MAX_CHARS) return null;
  return value;
}

/**
 * The summary a handoff was sent with, or undefined when Orbital has to write
 * one: a blank one says nothing. The provider guard asks this too, so that
 * what it lets through is what the route then writes nothing for.
 */
export function handoffSummaryOf(body: Record<string, unknown>): string | undefined {
  return (typeof body.summary === 'string' && body.summary.trim()) || undefined;
}

/** A member's refusal, passed on as it came; one it gave no words for named by its status. */
function passOn(res: MemberAnswer): { status: number; body: unknown } {
  const body = res.body as { sessionId?: unknown; error?: unknown } | null;
  if (res.status < 300 && typeof body?.sessionId === 'string') return { status: 200, body };
  return {
    status: res.status >= 400 ? res.status : 502,
    body: { error: typeof body?.error === 'string' ? body.error : 'member_refused', ...(body && typeof body === 'object' ? body : {}) },
  };
}

export function registerForkRoutes(app: FastifyInstance, deps: ForkRouteDeps): void {
  app.post('/api/sessions/:id/fork', async (req, reply) => {
    const { id } = req.params as { id: string };
    const raw = (req.body ?? {}) as Record<string, unknown>;
    const asker = req.headers[DEVICE_HEADER];
    const askedBy = typeof asker === 'string' ? asker : null;
    // The device the session runs on decides, whoever asks: a phone has no
    // switch of its own, and a member's may differ where settings are not shared.
    if (deps.settings.get(FORK_ENABLED_KEY) !== 'true') return reply.code(403).send({ error: 'fork_disabled' });
    const mode = raw.mode;
    if (mode !== 'fork' && mode !== 'handoff') return reply.code(400).send({ error: 'invalid_mode' });
    const note = optionalText(raw.note);
    const cwdAsked = optionalText(raw.cwd);
    if (note === null || optionalText(raw.summary) === null || cwdAsked === null) return reply.code(400).send({ error: 'invalid_text' });
    const summary = handoffSummaryOf(raw);
    if (summary !== undefined && mode !== 'handoff') return reply.code(400).send({ error: 'invalid_text' });
    if (raw.before !== undefined && (typeof raw.before !== 'string' || !raw.before || mode !== 'fork')) return reply.code(400).send({ error: 'invalid_message' });
    if (raw.to !== undefined && raw.to !== null && typeof raw.to !== 'string') return reply.code(400).send({ error: 'invalid_device' });
    const self = deps.selfId();
    const to = typeof raw.to === 'string' && raw.to !== '' && raw.to !== self ? raw.to : null;
    // Over a channel only to here or back to the asker: anything else would
    // spend this device's grant on a third member for someone else.
    if (to !== null && askedBy !== null && to !== askedBy) return reply.code(400).send({ error: 'not_forwarded' });
    // What goes to another device is the whole transcript.
    if (to !== null && raw.before !== undefined) return reply.code(400).send({ error: 'message_only_here' });

    const source = deps.source(id);
    if (!source) return reply.code(404).send({ error: 'not_found' });
    if (deps.inSetup(id)) return reply.code(409).send({ error: 'in_setup' });
    // A terminal's CLI goes on running whatever Orbital writes: handing it off would end only the planet.
    if (mode === 'handoff' && source.source === 'terminal') return reply.code(409).send({ error: 'terminal_session' });
    const cwd = to !== null ? (cwdAsked?.trim() || source.cwd) : source.cwd;
    const model = source.model ?? undefined;
    const effort = source.effort !== null ? { effort: source.effort } : {};
    const elsewhere = to !== null;
    const titled = source.title.trim();

    if (mode === 'fork') {
      const prompt = forkPrompt({
        instructions: instructionsOf(deps.settings.get(FORK_INSTRUCTIONS_KEY), DEFAULT_FORK_INSTRUCTIONS),
        note, elsewhere,
      });
      const title = titled ? `${titled} · fork` : undefined;
      if (to === null) {
        const before = typeof raw.before === 'string' ? await deps.forkPlace(id, raw.before) : undefined;
        if (before === null) return reply.code(409).send({ error: 'not_rewindable' });
        const sessionId = await deps.launch({
          from: id, cwd, prompt, permissionMode: source.permissionMode, model,
          claudeDirId: source.claudeDirId, title, resume: id, forkSession: true, ...effort,
          ...(before !== undefined ? { before } : {}),
        });
        return { ok: true, sessionId };
      }
      const refusal = deps.elsewhereRefusal(id);
      if (refusal) return reply.code(refusal.status).send(refusal.body);
      if (!deps.forkOnMember) return reply.code(409).send({ error: 'not_in_group' });
      const path = deps.transcriptPathOf(id);
      let bytes: Buffer;
      try {
        if (!path) throw new Error('no path');
        bytes = readFileSync(path);
      } catch {
        return reply.code(409).send({ error: 'no_transcript' });
      }
      const res = await deps.forkOnMember(to, bytes, {
        sourceId: id, cwd, prompt, permissionMode: source.permissionMode, ...(model ? { model } : {}), ...(title ? { title } : {}),
      });
      const answer = passOn(res);
      return reply.code(answer.status).send(answer.status === 200 ? { ok: true, ...(answer.body as object), machine: to } : answer.body);
    }

    // A session handing itself off writes its own handoff — the helper would
    // read a transcript that ends in the very call asking for it — and is not
    // ended: only the user ends a session (adr a-session-ends-only-when-the-user-ends-it).
    const caller = raw.caller === true;
    if (caller && summary === undefined) return reply.code(400).send({ error: 'summary_required' });
    let text = summary;
    if (text === undefined) {
      // Asked before the provider is made to write what that device would then not take.
      const refusal = to === null ? null : await deps.memberRefuses?.(to, source.provider);
      if (refusal) return reply.code(refusal.status).send(refusal.body);
      const written = await deps.writeHandoff(
        id, source, instructionsOf(deps.settings.get(HANDOFF_INSTRUCTIONS_KEY), DEFAULT_HANDOFF_INSTRUCTIONS),
      );
      if (!written.ok) return reply.code(502).send({ error: 'handoff_failed', message: written.error });
      text = written.text;
    }
    const prompt = handoffPrompt({ summary: text, note, elsewhere });
    let sessionId: string;
    if (to === null) {
      sessionId = await deps.launch({
        from: id, cwd, prompt, permissionMode: source.permissionMode, model, claudeDirId: source.claudeDirId, ...effort,
        ...(titled ? { title: titled } : {}),
      });
    } else {
      if (!deps.spawnOnMember) return reply.code(409).send({ error: 'not_in_group' });
      const answer = passOn(await deps.spawnOnMember(to, {
        cwd, prompt, permissionMode: source.permissionMode, requireDirectory: true, ...(model ? { model } : {}), ...effort,
        // An Orbital from before other providers takes the word for nothing, and needs none for Claude.
        ...(source.provider !== DEFAULT_PROVIDER ? { provider: source.provider } : {}),
      }));
      if (answer.status !== 200) return reply.code(answer.status).send(answer.body);
      sessionId = (answer.body as { sessionId: string }).sessionId;
    }
    const machine = to !== null ? { machine: to } : {};
    if (caller) return { ok: true, sessionId, ...machine, originalEnded: false };
    // The new session runs whatever happens next: an End that fails is said, not answered as a failed handoff.
    try {
      await deps.end(id);
    } catch (err) {
      deps.endFailed(id, err);
      return { ok: true, sessionId, ...machine, originalEnded: false };
    }
    return { ok: true, sessionId, ...machine, originalEnded: true };
  });

  /** A member's fork arriving: its transcript was staged by `blob_put` just before. */
  app.post('/api/sessions/fork-in', async (req, reply) => {
    if (req.headers[DEVICE_HEADER] === undefined) return reply.code(403).send({ error: 'members_only' });
    const raw = (req.body ?? {}) as Record<string, unknown>;
    const { ref, sourceId, cwd, prompt, permissionMode, model, title } = raw;
    if (typeof ref !== 'string' || typeof sourceId !== 'string' || typeof cwd !== 'string' || typeof prompt !== 'string'
      || !deps.isImportedMode(permissionMode)
      || (model !== undefined && typeof model !== 'string') || (title !== undefined && typeof title !== 'string')
      || prompt.length > FORK_TEXT_MAX_CHARS * 3) {
      return reply.code(400).send({ error: 'invalid_fork' });
    }
    if (!isExistingDirectory(cwd)) return reply.code(400).send({ error: 'no_such_directory' });
    const bytes = deps.staging.take(ref);
    if (!bytes) return reply.code(404).send({ error: 'transcript_not_staged' });
    const entries = transcriptEntries(bytes);
    if (entries.length === 0 || sessionIdOf(entries) !== sourceId) return reply.code(400).send({ error: 'invalid_transcript' });
    let forked: { sessionId: string; path: string };
    try {
      forked = await forkInto(entries, sourceId, cwd, deps.importProjectsDir());
    } catch (err) {
      return reply.code(500).send({ error: 'fork_failed', message: err instanceof Error ? err.message : String(err) });
    }
    try {
      const sessionId = await deps.launchImported({
        sessionId: forked.sessionId, cwd, prompt, permissionMode,
        ...(model ? { model } : {}), ...(title ? { title } : {}),
      });
      return { ok: true, sessionId };
    } catch (err) {
      // A fork that never started leaves no transcript behind to turn up as a terminal session.
      rmSync(forked.path, { force: true });
      return reply.code(500).send({ error: 'fork_failed', message: err instanceof Error ? err.message : String(err) });
    }
  });

  /** Whether the session's folder has uncommitted work: the dialog says so before a move. */
  app.get('/api/sessions/:id/fork-check', async (req, reply) => {
    const { id } = req.params as { id: string };
    const source = deps.source(id);
    if (!source) return reply.code(404).send({ error: 'not_found' });
    return { uncommitted: await deps.uncommittedFiles(source.cwd) };
  });
}
