/**
 * Fork and handoff (spec 2026-11-29-fork-and-handoff-design). The routes run
 * on the session's own device — the federation routes a session path there —
 * and start the new session here or on another member.
 */

import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { DEVICE_HEADER } from '../remote/inject.js';
import { isPermissionMode, type PermissionMode } from '../types.js';
import {
  DEFAULT_FORK_INSTRUCTIONS, DEFAULT_HANDOFF_INSTRUCTIONS, FORK_ENABLED_KEY, FORK_INSTRUCTIONS_KEY,
  FORK_TEXT_MAX_CHARS, HANDOFF_INSTRUCTIONS_KEY, forkPrompt, handoffPrompt, instructionsOf,
} from './prompts.js';
import type { HandoffOutcome } from './summary.js';
import { forkInto, sessionIdOf, transcriptEntries, type TranscriptStaging } from './transcript.js';

export type ForkMode = 'fork' | 'handoff';

/** What the routes need of the session they act on. */
export interface ForkSource {
  cwd: string;
  title: string;
  model: string | null;
  permissionMode: PermissionMode;
  claudeDirId: number;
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
    claudeDirId: number; title?: string; resume?: string; forkSession?: boolean;
  }): Promise<string>;
  /** Starts a session in this device's default directory from a transcript already written there. */
  launchImported(opts: { sessionId: string; cwd: string; prompt: string; permissionMode: PermissionMode; model?: string; title?: string }): Promise<string>;
  end(id: string): Promise<void>;
  /** Ends `id` once its current turn ends: a session that handed itself off. */
  endAfterTurn(id: string): void;
  transcriptPathOf(id: string): string | null;
  writeHandoff(id: string, source: ForkSource, instructions: string): Promise<HandoffOutcome>;
  spawnOnMember?(machine: string, body: Record<string, unknown>): Promise<MemberAnswer>;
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

function isDirectory(path: string): boolean {
  return isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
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
    // A member's request was let through by its own switch; this device's is for its own windows and sessions.
    if (askedBy === null && deps.settings.get(FORK_ENABLED_KEY) !== 'true') {
      return reply.code(403).send({ error: 'fork_disabled' });
    }
    const mode = raw.mode;
    if (mode !== 'fork' && mode !== 'handoff') return reply.code(400).send({ error: 'invalid_mode' });
    const note = optionalText(raw.note);
    const summary = optionalText(raw.summary);
    const cwdAsked = optionalText(raw.cwd);
    if (note === null || summary === null || cwdAsked === null) return reply.code(400).send({ error: 'invalid_text' });
    if (summary !== undefined && mode !== 'handoff') return reply.code(400).send({ error: 'invalid_text' });
    if (raw.to !== undefined && raw.to !== null && typeof raw.to !== 'string') return reply.code(400).send({ error: 'invalid_device' });
    const self = deps.selfId();
    const to = typeof raw.to === 'string' && raw.to !== '' && raw.to !== self ? raw.to : null;
    // Over a channel only to here or back to the asker: anything else would
    // spend this device's grant on a third member for someone else.
    if (to !== null && askedBy !== null && to !== askedBy) return reply.code(400).send({ error: 'not_forwarded' });

    const source = deps.source(id);
    if (!source) return reply.code(404).send({ error: 'not_found' });
    if (deps.inSetup(id)) return reply.code(409).send({ error: 'in_setup' });
    const cwd = to !== null ? (cwdAsked?.trim() || source.cwd) : source.cwd;
    const model = source.model ?? undefined;
    const elsewhere = to !== null;
    const titled = source.title.trim();

    if (mode === 'fork') {
      const prompt = forkPrompt({
        instructions: instructionsOf(deps.settings.get(FORK_INSTRUCTIONS_KEY), DEFAULT_FORK_INSTRUCTIONS),
        note, elsewhere,
      });
      const title = titled ? `${titled} · fork` : undefined;
      if (to === null) {
        const sessionId = await deps.launch({
          from: id, cwd, prompt, permissionMode: source.permissionMode, model,
          claudeDirId: source.claudeDirId, title, resume: id, forkSession: true,
        });
        return { ok: true, sessionId };
      }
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

    // A session handing itself off writes its own handoff: the helper would
    // read a transcript that ends in the very call asking for it.
    const caller = raw.caller === true;
    if (caller && summary === undefined) return reply.code(400).send({ error: 'summary_required' });
    let text = summary?.trim();
    if (!text) {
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
        from: id, cwd, prompt, permissionMode: source.permissionMode, model, claudeDirId: source.claudeDirId,
        ...(titled ? { title: titled } : {}),
      });
    } else {
      if (!deps.spawnOnMember) return reply.code(409).send({ error: 'not_in_group' });
      const answer = passOn(await deps.spawnOnMember(to, {
        cwd, prompt, permissionMode: source.permissionMode, requireDirectory: true, ...(model ? { model } : {}),
      }));
      if (answer.status !== 200) return reply.code(answer.status).send(answer.body);
      sessionId = (answer.body as { sessionId: string }).sessionId;
    }
    if (caller) deps.endAfterTurn(id);
    else await deps.end(id);
    return { ok: true, sessionId, ...(to !== null ? { machine: to } : {}) };
  });

  /** A member's fork arriving: its transcript was staged by `blob_put` just before. */
  app.post('/api/sessions/fork-in', async (req, reply) => {
    if (req.headers[DEVICE_HEADER] === undefined) return reply.code(403).send({ error: 'members_only' });
    const raw = (req.body ?? {}) as Record<string, unknown>;
    const { ref, sourceId, cwd, prompt, permissionMode, model, title } = raw;
    if (typeof ref !== 'string' || typeof sourceId !== 'string' || typeof cwd !== 'string' || typeof prompt !== 'string'
      || !isPermissionMode(permissionMode)
      || (model !== undefined && typeof model !== 'string') || (title !== undefined && typeof title !== 'string')
      || prompt.length > FORK_TEXT_MAX_CHARS * 3) {
      return reply.code(400).send({ error: 'invalid_fork' });
    }
    if (!isDirectory(cwd)) return reply.code(400).send({ error: 'no_such_directory' });
    const bytes = deps.staging.take(ref);
    if (!bytes) return reply.code(404).send({ error: 'transcript_not_staged' });
    const entries = transcriptEntries(bytes);
    if (entries.length === 0 || sessionIdOf(entries) !== sourceId) return reply.code(400).send({ error: 'invalid_transcript' });
    let forkedId: string;
    try {
      forkedId = await forkInto(entries, sourceId, cwd, deps.importProjectsDir());
    } catch (err) {
      return reply.code(500).send({ error: 'fork_failed', message: err instanceof Error ? err.message : String(err) });
    }
    const sessionId = await deps.launchImported({
      sessionId: forkedId, cwd, prompt, permissionMode,
      ...(model ? { model } : {}), ...(title ? { title } : {}),
    });
    return { ok: true, sessionId };
  });

  /** Whether the session's folder has uncommitted work: the dialog says so before a move. */
  app.get('/api/sessions/:id/fork-check', async (req, reply) => {
    const { id } = req.params as { id: string };
    const source = deps.source(id);
    if (!source) return reply.code(404).send({ error: 'not_found' });
    return { uncommitted: await uncommittedFiles(source.cwd) };
  });
}

/** How many paths `git status` lists as changed; null outside a repository or when git does not answer. */
export function uncommittedFiles(cwd: string): Promise<number | null> {
  return new Promise((resolve) => {
    execFile('git', ['status', '--porcelain'], { cwd, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(stdout.split('\n').filter((l) => l.trim()).length);
    });
  });
}
