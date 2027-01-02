/**
 * `POST /api/command` (spec 2026-12-30-command-orbital-in-words-design): one
 * sentence in, a proposal out. It changes nothing: the client runs the steps
 * through the routes its buttons use, so the checks and the grants are those
 * of a click.
 *
 * What goes to the model is decided here. A title comes from its
 * conversation, so a session of another provider or another profile is sent
 * by its folder and state alone (adr orbitals-own-questions-go-to-the-sessions-provider).
 */
import { tmpdir } from 'node:os';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_PROVIDER, type ApiProvider, type LastUsed } from '@orbital/shared/providers';
import {
  HOUSTON_MAX_ELSEWHERE, HOUSTON_MODEL_TIMEOUT_MS, HOUSTON_SETTING, HOUSTON_TEXT_MAX, usualIn,
  type HoustonElsewhere, type HoustonErrorCode, type HoustonFollowUp, type HoustonProposal, type HoustonRequest,
} from '@orbital/shared/houston';
import { inputRequired } from '../harness/logic.js';
import type { ErrorLog } from '../errors/log.js';
import type { HarnessTemplate } from '../harness/types.js';
import type { OrbitalModel } from '../models/catalog.js';
import { expandHome, isExistingDirectory } from '../paths.js';
import { DEVICE_HEADER } from '../remote/inject.js';
import type { SessionStatus } from '../types.js';
import type { HoustonReply } from './ask.js';
import { interpret, parseReply, UnusableAnswer } from './interpret.js';
import { commandText, listsText, systemPrompt, type HoustonLists, type ListedProject, type ListedSession } from './prompt.js';

/** How many of the newest sessions are read, and how many of them the model is given. */
export const HOUSTON_SESSIONS_READ = 200;
const SESSIONS_LISTED = 80;
export const HOUSTON_PROJECTS = 60;

export type AskHouston = (prompt: string, opts: { systemPrompt: string; timeoutMs: number; signal: AbortSignal }) => Promise<HoustonReply>;

type OwnSession = {
  id: string; title: string; cwd: string; lastAt: number | null; tagIds: number[];
  status: SessionStatus;
  /** It waits for an answer: a permission, a question, a gate. */
  asks: boolean;
  source: string;
  provider: string;
  sameAccount: boolean;
};

type OwnProject = {
  cwd: string;
  last: { provider: string; model: string | null; effort: string | null };
  lastUsed: Record<string, LastUsed | undefined>;
};

export type HoustonDeps = {
  settings: { get(key: string): string };
  ask: AskHouston;
  errors: Pick<ErrorLog, 'record'>;
  projects: () => OwnProject[];
  sessions: () => OwnSession[];
  tags: () => { id: number; name: string }[];
  harnesses: () => Pick<HarnessTemplate, 'id' | 'name' | 'scope' | 'inputs'>[];
  models: () => Promise<Pick<OrbitalModel, 'value' | 'shortVersion'>[]>;
  /** Every provider as New session is told of it. */
  providers: () => Promise<Pick<ApiProvider, 'id' | 'name' | 'status' | 'models' | 'modes'>[]>;
  /**
   * Whether a profile of another device is on the account the question is
   * asked under; false where that is not known.
   */
  sameAccountThere: (machine: string, claudeDirId: number) => boolean;
  /** Whether the device that asks may start sessions here; asked only of a request that came over a channel. */
  mayStart: (device: string) => boolean;
};

const STATUS: Record<HoustonErrorCode, number> = { off: 409, signed_out: 409, limit: 409, too_long: 400, timeout: 504, failed: 502 };

/** Folders nobody works in: a test's, a script's. */
const TEMPORARY = [...new Set([tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'])];
export const inTemporary = (cwd: string) => TEMPORARY.some((dir) => cwd === dir || cwd.startsWith(`${dir}/`));

function stateOf({ status, asks }: Pick<OwnSession, 'status' | 'asks'>): string {
  if (status === 'needs_input') return asks ? 'needs input' : 'done';
  return status;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';

/** A client's list of other devices' sessions; an entry that is not one is left out. */
function readElsewhere(raw: unknown): HoustonElsewhere[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, HOUSTON_MAX_ELSEWHERE).filter((s): s is HoustonElsewhere =>
    isRecord(s) && isText(s.id) && isText(s.title) && isText(s.cwd) && isText(s.state)
    && isRecord(s.machine) && isText(s.machine.id) && isText(s.machine.name)
    && Array.isArray(s.tagIds) && s.tagIds.every((t) => typeof t === 'number'));
}

const areOutcomes = (raw: unknown): boolean =>
  Array.isArray(raw) && raw.every((s) => isRecord(s) && isRecord(s.step) && isText(s.step.op) && isText(s.state));

/** What the text follows; null when it is not one of the two shapes. */
function readFollowUp(raw: unknown): HoustonFollowUp | null | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw) || !isText(raw.command)) return null;
  if (raw.kind === 'question') {
    return isText(raw.question) && Array.isArray(raw.options) && raw.options.every(isText)
      && (raw.done === undefined || areOutcomes(raw.done)) ? (raw as HoustonFollowUp) : null;
  }
  return raw.kind === 'failure' && areOutcomes(raw.steps) ? (raw as HoustonFollowUp) : null;
}

export async function houstonLists(
  deps: HoustonDeps,
  req: { sessionId: string | null; elsewhere: HoustonElsewhere[]; after?: HoustonFollowUp; device?: string },
): Promise<HoustonLists> {
  const [models, known] = await Promise.all([deps.models(), deps.providers()]);
  const ready = known.filter((p) => p.id === DEFAULT_PROVIDER || p.status === 'ready');
  const own = deps.sessions();
  // A session a failed list has started is named by what follows, whatever its age or title.
  const ran = req.after?.kind === 'failure' ? req.after.steps : (req.after?.done ?? []);
  const started = new Set(ran.flatMap((s) => s.sessionId ?? []));
  const keep = (id: string) => id === req.sessionId || started.has(id);
  const here = own
    .filter((s) => keep(s.id) || !inTemporary(s.cwd))
    .map((s): ListedSession => ({
      id: s.id, title: s.title, cwd: s.cwd, state: stateOf(s), tagIds: s.tagIds, lastAt: s.lastAt,
      ...(s.provider === DEFAULT_PROVIDER ? {} : { provider: s.provider }),
      ...(s.source === 'terminal' && s.status !== 'ended' ? { readOnly: true } : {}),
      ...(s.sameAccount ? {} : { untitled: true }),
    }));
  const mine = new Set(own.map((s) => s.id));
  const titled = (s: HoustonElsewhere) => (s.provider ?? DEFAULT_PROVIDER) === DEFAULT_PROVIDER
    && typeof s.claudeDirId === 'number' && deps.sameAccountThere(s.machine.id, s.claudeDirId);
  const there = req.elsewhere.filter((s) => !mine.has(s.id)).map((s): ListedSession => ({
    id: s.id, title: s.title, cwd: s.cwd, machine: { id: s.machine.id, name: s.machine.name },
    state: s.state, tagIds: s.tagIds, lastAt: null,
    ...(s.readOnly ? { readOnly: true } : {}),
    ...(s.provider !== undefined && s.provider !== DEFAULT_PROVIDER ? { provider: s.provider } : {}),
    ...(titled(s) ? {} : { untitled: true }),
  }));
  const listed = [...here.filter((s, i) => i < SESSIONS_LISTED || keep(s.id)), ...there];

  const knows = {
    ready: (id: string) => ready.some((p) => p.id === id),
    neverAsks: (id: string, mode: string) => known.find((p) => p.id === id)?.modes.list.find((m) => m.id === mode)?.neverAsks === true,
    // A setting of New session's; Houston starts what it would.
    remembersModel: deps.settings.get('remember_model_per_project') !== 'false',
  };
  const projects = deps.projects().filter((p) => !inTemporary(p.cwd))
    .map((p): ListedProject => ({ cwd: p.cwd, usual: (provider) => usualIn(p, knows, provider) }));
  const seen = new Set<string>();
  for (const { cwd, machine } of there) {
    const key = `${machine!.id}\n${cwd}`;
    if (seen.has(key)) continue;
    seen.add(key);
    projects.push({ cwd, machine });
  }

  const counts = new Map<number, number>();
  for (const s of [...own, ...there]) for (const id of s.tagIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  return {
    projects,
    sessions: listed,
    tags: deps.tags().map((t) => ({ ...t, sessions: counts.get(t.id) ?? 0 })),
    harnesses: deps.settings.get('harness_enabled') !== 'true' ? [] : deps.harnesses().map((t) => ({
      id: t.id, name: t.name, root: t.scope.kind === 'project' ? t.scope.root : null,
      inputs: t.inputs.map((input) => ({ key: input.key, label: input.label, required: inputRequired(input) })),
    })),
    models: [
      ...models.map((m) => ({ value: m.value, name: m.shortVersion })),
      ...ready.filter((p) => p.id !== DEFAULT_PROVIDER).flatMap((p) => (p.models ?? []).map((m) => ({ value: m.id, name: m.name, provider: p.id }))),
    ],
    providers: ready.map((p) => ({ id: p.id, name: p.name, modes: p.modes.list.map((m) => m.id) }))
      .sort((a, b) => Number(b.id === DEFAULT_PROVIDER) - Number(a.id === DEFAULT_PROVIDER)),
    current: req.sessionId === null ? -1 : listed.findIndex((s) => s.id === req.sessionId),
    canStart: req.device === undefined || deps.mayStart(req.device),
  };
}

export function registerHoustonRoutes(app: FastifyInstance, deps: HoustonDeps): void {
  app.post('/api/command', async (req, reply) => {
    const refuse = (error: HoustonErrorCode, until?: number) => reply.code(STATUS[error]).send({ error, ...(until ? { until } : {}) });
    if (deps.settings.get(HOUSTON_SETTING.enabled) !== 'true') return refuse('off');
    const body = (isRecord(req.body) ? req.body : {}) as Partial<Record<keyof HoustonRequest, unknown>>;
    const text = isText(body.text) ? body.text.trim() : '';
    const after = readFollowUp(body.after);
    if (after === null || (!text && after?.kind !== 'failure')) return reply.code(400).send({ error: 'invalid_command' });
    if (text.length > HOUSTON_TEXT_MAX) return refuse('too_long');

    // Stop, or the field closed: the call ends with the request.
    const gone = new AbortController();
    const onClose = () => { if (!reply.raw.writableEnded) gone.abort(); };
    reply.raw.once('close', onClose);
    const device = req.headers[DEVICE_HEADER];
    try {
      const lists = await houstonLists(deps, {
        sessionId: isText(body.sessionId) ? body.sessionId : null,
        elsewhere: readElsewhere(body.elsewhere),
        after,
        ...(isText(device) ? { device } : {}),
      });
      const answer = await deps.ask(`${listsText(lists, Date.now())}\n\n${commandText(text, after, lists)}`, {
        systemPrompt: systemPrompt(lists), timeoutMs: HOUSTON_MODEL_TIMEOUT_MS, signal: gone.signal,
      });
      if ('error' in answer) return refuse(answer.error, answer.until);
      const proposal: HoustonProposal = interpret(parseReply(answer.text), lists, {
        folder: (path) => {
          const cwd = expandHome(path).replace(/(.)\/+$/, '$1');
          return isExistingDirectory(cwd) ? cwd : null;
        },
        defaultMode: deps.settings.get('default_permission_mode') || 'acceptEdits',
        defaultModel: deps.settings.get('default_model') || null,
        said: [text, after?.command ?? ''].join('\n'),
      });
      return proposal;
    } catch (err) {
      if (gone.signal.aborted) return reply;
      deps.errors.record({
        source: 'server', kind: 'api_request',
        message: err instanceof UnusableAnswer ? `Houston could not use the model's answer: ${err.message}` : err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: 'understanding a command' },
      });
      return refuse('failed');
    } finally {
      reply.raw.removeListener('close', onClose);
    }
  });
}
