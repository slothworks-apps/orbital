import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AlertsService } from '../src/alerts/service.js';
import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { eq } from 'drizzle-orm';
import { EventEmitter } from 'node:events';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { FILE_PREVIEW_MAX_BYTES } from '../src/files/preview.js';
import { FILE_COMPLETE_MAX } from '../src/files/complete.js';
import { FIND_LIST_MAX, ListingCache } from '../src/files/findByName.js';
import { DIRS_MAX } from '../src/files/directory.js';
import { OUTPUT_TAIL_BYTES } from '../src/files/taskOutput.js';
import { ATTACHMENT_MAX_BYTES, FILE_ATTACHMENT_MAX_BYTES } from '../src/api/routes.js';
import type { OrbitalDb } from '../src/db/database.js';
import { SharedSettingsStore } from '../src/settings/sharedSettings.js';
import { SharedTagsStore } from '../src/tags/sharedTags.js';
import type { StampedTag } from '@orbital/shared/sharedSettings';
import { PROGRESS_TOOL } from '@orbital/shared/progress';
import {
  countSweepable,
  parseRetentionDays,
  retentionCutoff,
  sweepSessions,
  RETENTION_KEY,
} from '../src/retention.js';
import {
  claudeDirs as claudeDirsTable, harnessMessages, pendingRewinds, sessionColumns, sessions, sessionSetups, sessionStats, sessionTags, settings as settingsTable, tags,
} from '../src/db/schema.js';
import { HIST_BUCKET_COUNT } from '../src/stats/constants.js';
import { MODEL_PRICING } from '../src/stats/pricing.js';
import { recordPermissionWait } from '../src/stats/store.js';
import { registerRoutes, type RouteClaudeDirContext, type RouteContext } from '../src/api/routes.js';
import { ClaudeDirsService, seedClaudeDirs } from '../src/claudeDirs/service.js';
import { McpConfig } from '../src/mcp/config.js';
import { buildServer, publishLiveSession, republishCwds } from '../src/index.js';
import { keepContextReport, keptContextReport } from '../src/contextReport/store.js';
import { Hub } from '../src/api/hub.js';
import { GitStore } from '../src/git/store.js';
import { BranchStatusStore } from '../src/git/branchStatusStore.js';
import { IdeStore } from '../src/ide/store.js';
import { Runner } from '../src/runner/runner.js';
import { resolveClaudeCodeVersion } from '../src/runner/version.js';
import { sdkBundledCliAvailable } from '../src/runner/claudeCli.js';
import type { SessionRow, SessionStatus } from '../src/types.js';
import { SubagentStore, SubagentTranscripts } from '../src/transcript/subagents.js';
import { BackgroundTaskStore } from '../src/transcript/backgroundTasks.js';
import { TerminalStore } from '../src/terminal/store.js';
import { RecentToolsStore } from '../src/transcript/recentTools.js';
import { createImageStore, type ImageStore } from '../src/images/store.js';
import { RemoteService } from '../src/remote/service.js';
import type { CrewService } from '../src/crew/service.js';
import { CONTROL_HEADER, DEVICE_HEADER } from '../src/remote/inject.js';
import { createFileStore } from '../src/files/store.js';
import { ErrorLog } from '../src/errors/log.js';
import { Narrator, type NarrateQueryFn } from '../src/walkthrough/narrator.js';
import { SESSION_CONTEXT, SESSION_RULES, SESSION_TIPS, composeAppendix } from '../src/runner/sessionInstructions.js';
import { ClaudeDriver } from '../src/providers/claude/driver.js';
import { ProviderAvailability } from '../src/providers/availability.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { ProviderDriver } from '../src/providers/types.js';
import { fakeDriver } from './fakeDriver.js';
import { makeTmpDir, openTmpDb, makeHomeDir } from './tmp.js';
import { TranscriptStaging } from '../src/fork/transcript.js';
import { NotesService } from '../src/notes/service.js';
import { NOTES_EVENT, SESSION_NOTES_ENABLED_KEY, readNoteResult } from '@orbital/shared/notes';
import { ViewsService } from '../src/views/service.js';
import { VIEWS_CDN_HOSTS_KEY, VIEWS_ENABLED_KEY, VIEW_SEND_MAX_BYTES, VIEW_TOOL } from '@orbital/shared/views';

/**
 * The narrate query when a test does not script one: it fails, which no
 * test that leaves it in place ever reaches.
 */
const noNarrateQuery: NarrateQueryFn = () => { throw new Error('no narrate query in this test'); };

import { HarnessService } from '../src/harness/service.js';

/** A harness that is switched off and sends nowhere — enough for routes that do not use it. */
function stubHarness(db: OrbitalDb) {
  return new HarnessService({
    db, isEnabled: () => false, cwdOf: () => undefined, decisionPending: () => false,
    backgroundWork: () => false, isWaiting: () => false, send: () => null,
    askWatcher: async () => 'STOP', askDrafter: async () => '', askReviewer: async () => '', publish: () => {},
  });
}

/**
 * The titler's two entry points. No test in this file asks it to name
 * anything — `retitleEndToEnd.test.ts` and `nameOnFirstMessage.test.ts` drive
 * it against a real titler with a fake model behind it.
 */
const stubTitler = () =>
  ({ retitleNow: async () => ({ title: '', changed: false }), nameFromFirstMessage: async () => false }) as any;

/**
 * A real remote service that stays off: no test here sets `remote_enabled`,
 * so it never builds an identity or dials a relay. Its routes are covered in
 * `remoteRoutes.test.ts`.
 */
const stubRemote = (
  db: OrbitalDb,
  hub: Hub,
  images: ImageStore,
  imagesDir: string,
  settings: { get(key: string): string; set?(key: string, value: string): void },
) => {
  const settingsWithSet = {
    get: settings.get,
    set: settings.set ?? (() => {}),
  };
  return new RemoteService({
    db, hub, images, imagesDir, dataDir: imagesDir, serverVersion: 'test', settings: settingsWithSet,
    inject: async () => ({ statusCode: 404, body: '' }),
    allSettings: () => ({}),
  });
};

/**
 * One git store for the whole suite. These tests use invented cwds like
 * `/w/x`, so every lookup resolves to "no repository" and the cache makes
 * that free; watching is off so no watch handle outlives a test.
 */
const gitStore = new GitStore({ watch: false });

/**
 * One IDE store for the whole suite, never started: no lock is read, nothing
 * connects, and `locate` answers null for every cwd — which is the state of
 * every machine with no editor running, and what these tests are about.
 * `ideStore.test.ts` drives a started one against locks it writes itself.
 */
const ideStore = new IdeStore({ claudeDir: '/nonexistent', watch: false });

/**
 * One branch status store for the suite, both settings off: it reads nothing,
 * and every session shapes without a `branch` key. The branch status routes'
 * own tests build one with injected readers.
 */
const branchStatusStore = new BranchStatusStore({ git: gitStore, settings: { get: () => '' } });

/**
 * MCP config with no CLI and no config file: nothing here touches it, and
 * nothing may reach the real `~/.claude.json`. `mcpRoutes.test.ts` drives
 * the MCP routes against an injected one.
 */
const noMcp = new McpConfig({ cliPath: null, claudeJsonPath: '/nonexistent/.claude.json' });

/**
 * The Claude directories of a hand-built route context: row 1, seeded and
 * pointed at `path`, and every context answering with `models`. Real, so the
 * routes' directory checks run against the service they use in the server.
 */
function testClaudeDirs(
  db: OrbitalDb, settings: { get(k: string): string; set(k: string, v: string): void }, path: string, models: object,
) {
  seedClaudeDirs(db, { home: '/nonexistent-home' });
  const dirs = new ClaudeDirsService<RouteClaudeDirContext>({
    db, settings, override: path, home: '/nonexistent-home',
    startContext: () => ({ models: models as RouteClaudeDirContext['models'], stop: () => {} }),
  });
  dirs.start();
  return dirs;
}

/**
 * A real retention context wired to the test's own database, so the route
 * tests exercise the sweep and its preview rather than a stub that could
 * agree with a broken implementation.
 */
function retentionFor(db: OrbitalDb) {
  const stored = () =>
    db.select({ value: settingsTable.value }).from(settingsTable)
      .where(eq(settingsTable.key, RETENTION_KEY)).get()?.value ?? '';
  return {
    sweep: () => {
      const now = Date.now();
      return sweepSessions(db, retentionCutoff(parseRetentionDays(stored()), now), now);
    },
    preview: (value: string) =>
      countSweepable(db, retentionCutoff(parseRetentionDays(value), Date.now())),
  };
}

function makeApp(opts: {
  projectsDir?: string; ide?: IdeStore; narrateQueryFn?: NarrateQueryFn; branchStatus?: BranchStatusStore;
  createIssue?: RouteContext['createIssue']; findSimilarIssues?: RouteContext['findSimilarIssues'];
  checkDuplicates?: RouteContext['checkDuplicates']; endCli?: RouteContext['endCli'];
  sharedSettings?: (db: OrbitalDb) => RouteContext['sharedSettings']; controlKey?: string;
  fileListings?: ListingCache; views?: boolean; notes?: boolean;
  fork?: RouteContext['fork']; spawnOnMember?: RouteContext['spawnOnMember'];
  /** Beside Claude's. */
  drivers?: ProviderDriver[];
} = {}) {
  const db = openTmpDb('api');
  db.insert(tags).values({ id: 10, name: 'work', hue: 210 }).run();
  db.insert(sessions)
    .values([
      {
        id: 's1', projectDir: 'p', cwd: '/w/x', title: 'auth fix', lastAt: 200,
        source: 'terminal', permissionMode: 'acceptEdits',
      },
      {
        id: 's2', projectDir: 'p', cwd: '/w/y', title: 'recipe', lastAt: 100,
        source: 'terminal', permissionMode: null,
      },
    ])
    .run();
  db.insert(sessionTags).values({ sessionId: 's1', tagId: 10, origin: 'manual' }).run();
  const registry = {
    get: (id: string) => (id === 's1' ? { sessionId: 's1', pid: 4242, status: 'working' } : undefined),
    all: () => [{ sessionId: 's1', pid: 4242, status: 'working' }],
    rescan: () => {},
    drop: (_id: string) => {},
  };
  const startCalls: any[] = [];
  const sendCalls: any[] = [];
  const providers = new ProviderRegistry([new ClaudeDriver({}), ...(opts.drivers ?? [])]);
  const runner = {
    providers,
    availability: new ProviderAvailability(providers),
    // Idle by default; the walkthrough tests reassign it to a mid-turn status.
    status: (_id: string): SessionStatus | undefined => undefined, active: () => [],
    // Nothing is out working for any of these by default — see
    // `Runner.awaitingSubagents`.
    awaitingSubagents: (_id: string) => false,
    compacting: (_id: string) => null,
    lastCompacted: (_id: string) => null,
    start: async (body: any) => { startCalls.push(body); return 'web-9'; },
    // The rows' folders are made up: nothing here spawns into them.
    folderExists: (_path: string) => true,
    hasDueTurns: (_id: string) => false,
    send: (id: string, text: string, attachments?: string[]): void => {
      sendCalls.push({ id, text, attachments });
      throw new Error(`session ${id} is not active`);
    },
    // No live query by default — the fs catalog alone, which is what an ended
    // session and the dialog get. Tests that want the SDK half replace this.
    commands: async (_id: string): Promise<any[] | null> => null,
    // Nothing parked on a question by default — the state of every session
    // that is not waiting on one. Tests that want a decision replace both.
    pendingDecision: (_id: string): any => null,
    waitingView: (_id: string): any => null,
    answerDecision: (_id: string, _decisionId: string, _answers: Record<string, string>) => false,
    interrupt: async () => {}, stop: async () => {}, hasRun: (_id: string) => false,
    stopAndWait: async (_id: string): Promise<void> => {},
    // Nothing sent and unwritten, no live notice: a session this Runner does not hold.
    sentTurns: (_id: string, _inFile: (uuid: string) => boolean): any[] => [],
    liveNotice: (_id: string): any => null,
  };
  const hub = new Hub();
  const modelCatalog = {
    list: async () => [
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5', family: 'Sonnet', version: 'Sonnet 5', shortVersion: 'Sonnet 5', variant: null, blurb: 'Efficient', contextWindow: 200_000 },
    ],
    recordContextWindows: () => {},
    learnedContextWindows: () => ({ 'claude-fable-5': 1_000_000 }),
    validate: vi.fn(async (model: string) => ({
      ok: true, model, resolvedModel: model, contextWindow: 200_000,
    })),
  };
  const app = Fastify();
  // The attachments route is multipart, so the parser the real server installs
  // has to be here too — without it every upload would 415 before reaching a
  // single one of its own checks.
  app.register(multipart);
  const subagents = new SubagentStore();
  const subagentTranscripts = new SubagentTranscripts();
  const backgroundTasks = new BackgroundTaskStore({ db });
  const recentTools = new RecentToolsStore();
  const errors = new ErrorLog({ db, hub });
  const imagesDir = makeTmpDir('images');
  const imageStore = createImageStore(imagesDir);
  const filesDir = makeTmpDir('files');
  const fileStore = createFileStore(filesDir);
  // An empty `~/.claude` per app: the command catalog reads real files, so a
  // test that wants commands writes them.
  const claudeDir = makeTmpDir('claude');
  const narrator = new Narrator({
    db, queryFn: opts.narrateQueryFn ?? noNarrateQuery, model: () => '',
    onFinish: (id) => hub.publish(`session:${id}`, { event: 'walkthrough_narration' }),
  });
  const settings = {
    get: (k: string) =>
      db.select({ value: settingsTable.value }).from(settingsTable)
        .where(eq(settingsTable.key, k)).get()?.value ?? '',
    set: (k: string, v: string) =>
      void db
        .insert(settingsTable)
        .values({ key: k, value: v })
        .onConflictDoUpdate({ target: settingsTable.key, set: { value: v } })
        .run(),
  };
  const viewsDataDir = makeTmpDir('views');
  const views = opts.views
    ? new ViewsService({
        isEnabled: () => settings.get(VIEWS_ENABLED_KEY) === 'true',
        dataDir: viewsDataDir,
        cwdOf: () => null,
        runner: () => runner as any,
      })
    : undefined;
  const notes = opts.notes
    ? new NotesService({
        db,
        isEnabled: () => settings.get(SESSION_NOTES_ENABLED_KEY) === 'true',
        onChange: (id) => hub.publish(`session:${id}`, { event: NOTES_EVENT }),
        recordError: (_id, err) => { throw err; },
      })
    : undefined;
  registerRoutes(app, {
    harness: stubHarness(db),
    views,
    notes,
    db, registry: registry as any, runner: runner as any, hub,
    claudeDirs: testClaudeDirs(db, settings, claudeDir, modelCatalog),
    transcriptPath: (id, projectDir) => join(opts.projectsDir ?? '/nonexistent', projectDir, `${id}.jsonl`),
    images: imageStore, imagesDir, files: fileStore,
    subagents,
    backgroundTasks,
    terminals: new TerminalStore({ shell: { file: '/bin/sh', args: [] } }),
    recentTools,
    git: gitStore,
    ide: opts.ide ?? ideStore,
    fileListings: opts.fileListings,
    branchStatus: opts.branchStatus ?? branchStatusStore,
    subagentTranscripts,
    errors,
    titler: stubTitler(),
    narrator,
    mcpFor: () => noMcp,
    // Off (no `remote_enabled` row), so nothing starts; `remoteRoutes.test.ts` covers it.
    remote: stubRemote(db, hub, imageStore, imagesDir, settings),
    settings,
    retention: retentionFor(db),
    // Never the real ones: a test that forgot to stub them would file an issue on GitHub.
    createIssue: opts.createIssue ?? (async () => { throw new Error('createIssue is not stubbed'); }),
    findSimilarIssues: opts.findSimilarIssues ?? (async () => { throw new Error('findSimilarIssues is not stubbed'); }),
    checkDuplicates: opts.checkDuplicates ?? (async () => { throw new Error('checkDuplicates is not stubbed'); }),
    ghLogin: async () => null,
    // Never the real one: a test that forgot to stub it would signal a real pid.
    endCli: opts.endCli ?? (async () => { throw new Error('endCli is not stubbed'); }),
    sharedSettings: opts.sharedSettings?.(db),
    controlKey: opts.controlKey,
    fork: opts.fork,
    spawnOnMember: opts.spawnOnMember,
  });
  return {
    app, db, runner, hub, registry, startCalls, sendCalls, modelCatalog, subagents, subagentTranscripts, backgroundTasks, errors,
    imageStore, imagesDir, filesDir, claudeDir, settings, views, viewsDataDir, notes,
  };
}

/** The body of a response that had to succeed — a 500 reads as a diff in the
 * shape assertion otherwise, which is a slow way to find out. */
function res200(res: { statusCode: number; json: () => any }): any {
  expect(res.statusCode).toBe(200);
  return res.json();
}

/** Subscribes a fake socket to a Hub topic and collects published payloads. */
function subscribeFake(hub: Hub, topic: string) {
  const received: any[] = [];
  const socket: any = {
    send: (d: string) => received.push(JSON.parse(d)),
    handlers: {} as Record<string, Function>,
    on(ev: string, cb: Function) { this.handlers[ev] = cb; },
  };
  hub.handleSocket(socket);
  socket.handlers['message'](JSON.stringify({ type: 'subscribe', topic }));
  return received;
}

describe('REST routes', () => {
  let app: FastifyInstance;
  let db: any;
  let runner: any;
  let hub: Hub;
  let registry: any;
  let startCalls: any[];
  let subagents: SubagentStore;
  let subagentTranscripts: SubagentTranscripts;
  beforeEach(() => {
    const result = makeApp();
    app = result.app;
    db = result.db;
    runner = result.runner;
    hub = result.hub;
    registry = result.registry;
    startCalls = result.startCalls;
    subagents = result.subagents;
    subagentTranscripts = result.subagentTranscripts;
  });

  it('GET /api/sessions carries each session\'s running subagents', async () => {
    subagents.feed('s1', [
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 't1', name: 'Task', input: { description: 'reviewer' } },
          ],
        },
      },
    ]);
    const body = (await app.inject({ method: 'GET', url: '/api/sessions' })).json();
    expect(body.sessions[0].subagents).toEqual([
      { id: 't1', name: 'reviewer', state: 'working', startedAt: expect.any(Number) },
    ]);
    // A session with none says so explicitly rather than omitting the field.
    expect(body.sessions[1].subagents).toEqual([]);
  });

  it('GET /api/sessions carries the decision a session is parked on', async () => {
    const decision = { id: 'tu-1', kind: 'question', input: { questions: [] }, createdAt: 1 };
    runner.pendingDecision = (id: string) => (id === 's1' ? decision : null);
    const body = (await app.inject({ method: 'GET', url: '/api/sessions' })).json();
    // This is how a reloaded page gets its question back.
    expect(body.sessions[0].pendingDecision).toEqual(decision);
    expect(body.sessions[1].pendingDecision).toBeNull();
  });

  it('GET /api/sessions lists by recency with merged status and tags', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/sessions' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.sessions.map((s: any) => s.id)).toEqual(['s1', 's2']);
    expect(body.sessions[0]).toMatchObject({ status: 'working', tagIds: [10] });
    expect(body.sessions[1].status).toBe('ended');
  });

  it('GET /api/sessions carries a harness drafting conversation while it is open, and drops it once ended', async () => {
    db.insert(sessions).values({ id: 'talk', projectDir: '', cwd: '/w/x', source: 'web', lastAt: 300, purpose: 'harness_draft' }).run();
    const open = (await app.inject({ method: 'GET', url: '/api/sessions' })).json().sessions;
    expect(open.find((s: any) => s.id === 'talk')).toMatchObject({ purpose: 'harness_draft', harnessGate: null });
    expect(open.find((s: any) => s.id === 's1').purpose).toBeNull();
    const received = subscribeFake(hub, 'sessions');
    await app.inject({ method: 'POST', url: '/api/sessions/talk/end' });
    expect(received).toContainEqual({ topic: 'sessions', event: 'remove', sessionId: 'talk' });
    const after = (await app.inject({ method: 'GET', url: '/api/sessions' })).json().sessions;
    expect(after.map((s: any) => s.id)).not.toContain('talk');
  });

  it('GET /api/sessions?tag=10&q=auth filters', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/sessions?tag=10&q=auth' });
    expect(res.json().sessions.map((s: any) => s.id)).toEqual(['s1']);
  });

  it('GET /api/sessions?tag= takes several tags, any of which lets a session through', async () => {
    db.insert(tags).values({ id: 11, name: 'home', hue: 30 }).run();
    db.insert(tags).values({ id: 12, name: 'empty', hue: 90 }).run();
    db.insert(sessionTags).values({ sessionId: 's2', tagId: 11, origin: 'manual' }).run();
    const ids = async (tag: string) =>
      (await app.inject({ method: 'GET', url: `/api/sessions?tag=${tag}` })).json().sessions.map((s: any) => s.id);
    expect(await ids('10,11')).toEqual(['s1', 's2']);
    expect(await ids('11,12')).toEqual(['s2']);
    // A single id, as older clients send it.
    expect(await ids('10')).toEqual(['s1']);
  });

  // The phone's ENDED fold, read only when it is opened. A pinned ended
  // session is not in the fold, and comes with the list.
  it('GET /api/sessions?ended= leaves the unpinned ended sessions out, or returns only them', async () => {
    db.insert(sessions).values({ id: 'pin', projectDir: '', cwd: '/w/p', source: 'web', lastAt: 50, endedAt: 60, pinnedAt: 70 }).run();
    db.insert(sessions).values({ id: 'old', projectDir: '', cwd: '/w/o', source: 'web', lastAt: 150, endedAt: 160 }).run();
    const ids = (body: any) => body.sessions.map((s: any) => s.id);

    const all = res200(await app.inject({ method: 'GET', url: '/api/sessions' }));
    expect(ids(all)).toEqual(['pin', 's1', 'old', 's2']);
    expect(all).not.toHaveProperty('ended');

    const listed = res200(await app.inject({ method: 'GET', url: '/api/sessions?ended=exclude' }));
    expect(ids(listed)).toEqual(['pin', 's1']);
    expect(listed.ended).toEqual({ count: 2, latestAt: 150 });

    const fold = res200(await app.inject({ method: 'GET', url: '/api/sessions?ended=only' }));
    expect(ids(fold)).toEqual(['old', 's2']);

    // The count is the page `ended=only` would return, not the whole index.
    const capped = res200(await app.inject({ method: 'GET', url: '/api/sessions?ended=exclude&limit=1' }));
    expect(capped.ended).toEqual({ count: 1, latestAt: 150 });
  });

  it('GET /api/sessions carries the running subagents and the totals; GET /api/sessions/:id every one', async () => {
    subagents.feedTask('s1', { type: 'system', subtype: 'task_started', task_id: 'a1', description: 'done', task_type: 'local_agent' } as any);
    subagents.feedTask('s1', { type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed' } as any);
    subagents.feedTask('s1', { type: 'system', subtype: 'task_started', task_id: 'a2', description: 'busy', task_type: 'local_agent' } as any);
    const listed = res200(await app.inject({ method: 'GET', url: '/api/sessions' })).sessions[0];
    expect(listed.subagents.map((a: any) => a.id)).toEqual(['a2']);
    expect(listed).toMatchObject({ subagentCount: 2, backgroundTaskCount: 0 });
    const detail = res200(await app.inject({ method: 'GET', url: '/api/sessions/s1' })).session;
    expect(detail.subagents.map((a: any) => a.id)).toEqual(['a1', 'a2']);
  });

  it('PATCH /api/sessions/:id renames', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/sessions/s1', payload: { title: 'renamed' },
    });
    expect(res.statusCode).toBe(200);
    const list = await app.inject({ method: 'GET', url: '/api/sessions?q=renamed' });
    expect(list.json().sessions).toHaveLength(1);
  });

  it('PATCH /api/sessions/:id marks the title as one a person typed', async () => {
    await app.inject({
      method: 'PATCH', url: '/api/sessions/s1', payload: { title: 'renamed by hand' },
    });
    const row = db.select().from(sessions).where(eq(sessions.id, 's1')).get();
    expect(row.titleSource).toBe('manual');
  });

  it('PUT /api/sessions/:id/tags records manual add and removal', async () => {
    await app.inject({ method: 'PUT', url: '/api/sessions/s2/tags', payload: { tagIds: [10] } });
    const list = await app.inject({ method: 'GET', url: '/api/sessions?tag=10' });
    expect(list.json().sessions.map((s: any) => s.id).sort()).toEqual(['s1', 's2']);
  });

  it('PUT /api/sessions/:id/tags removing a rule-derived tag actually removes it (C1)', async () => {
    // s1 is seeded with a manual tag, and a manual pick outranks a rule tag
    // (one tag per session) — so drop it first, or the rule tag below would
    // never be the effective one.
    await app.inject({ method: 'PUT', url: '/api/sessions/s1/tags', payload: { tagIds: [] } });

    // Create a tag whose rule matches s1's cwd, so session_tags gets a
    // 'rule'-origin row for it.
    const tagRes = await app.inject({
      method: 'POST', url: '/api/tags', payload: { name: 'ruletag', hue: 5 },
    });
    const ruleTagId = tagRes.json().id;
    const ruleRes = await app.inject({
      method: 'POST', url: '/api/tag-rules',
      payload: { tagId: ruleTagId, condition: 'path_matches', pattern: '/w/x' },
    });
    const ruleId = ruleRes.json().id;

    const before = await app.inject({ method: 'GET', url: '/api/sessions/s1' });
    expect(before.json().session.tagIds).toContain(ruleTagId);

    // Remove every tag via PUT, including the rule-derived one.
    await app.inject({ method: 'PUT', url: '/api/sessions/s1/tags', payload: { tagIds: [] } });
    const after = await app.inject({ method: 'GET', url: '/api/sessions/s1' });
    expect(after.json().session.tagIds).not.toContain(ruleTagId);

    // An unrelated rule mutation re-runs regenerateRuleTags; the manual
    // removal must still be honored (the tag must not come back).
    await app.inject({ method: 'PATCH', url: `/api/tag-rules/${ruleId}`, payload: { position: 0 } });
    const afterMutation = await app.inject({ method: 'GET', url: '/api/sessions/s1' });
    expect(afterMutation.json().session.tagIds).not.toContain(ruleTagId);
  });

  it('tags + rules CRUD and preview', async () => {
    const created = await app.inject({
      method: 'POST', url: '/api/tags', payload: { name: 'oncall', hue: 60 },
    });
    expect(created.statusCode).toBe(201);
    const tagId = created.json().id;
    const rule = await app.inject({
      method: 'POST', url: '/api/tag-rules',
      payload: { tagId, condition: 'path_matches', pattern: '^/oncall/' },
    });
    expect(rule.statusCode).toBe(201);
    const preview = await app.inject({
      method: 'POST', url: '/api/tag-rules/preview',
      payload: { cwd: '/oncall/runbooks', title: '', permissionMode: null },
    });
    expect(preview.json()).toMatchObject({ tagId });
  });

  // Spec 2026-10-25-tag-toggles-and-order-design § 2: the order is the user's.
  describe('tag order', () => {
    const tagIds = async () =>
      (await app.inject({ method: 'GET', url: '/api/tags' })).json().tags.map((t: { id: number }) => t.id);

    it('a new tag lands last', async () => {
      const before = await tagIds();
      const made = (await app.inject({ method: 'POST', url: '/api/tags', payload: { name: 'later', hue: 40 } })).json().id;
      expect(await tagIds()).toEqual([...before, made]);
    });

    it('PUT /api/tags/order takes a full permutation and GET follows it, default tag included', async () => {
      await app.inject({ method: 'POST', url: '/api/tags', payload: { name: 'later', hue: 40 } });
      const reversed = [...(await tagIds())].reverse();
      const res = await app.inject({ method: 'PUT', url: '/api/tags/order', payload: { ids: reversed } });
      expect(res.statusCode).toBe(200);
      expect(await tagIds()).toEqual(reversed);
      // And a tag made after the reorder still goes last.
      const made = (await app.inject({ method: 'POST', url: '/api/tags', payload: { name: 'newest', hue: 90 } })).json().id;
      expect(await tagIds()).toEqual([...reversed, made]);
    });

    it('announces every change of the tag list on the tags topic, and a refused order not at all', async () => {
      const frames = subscribeFake(hub, 'tags');
      const changes = () => frames.filter((f) => f.topic === 'tags' && f.event === 'changed').length;
      const id = (await app.inject({ method: 'POST', url: '/api/tags', payload: { name: 'later', hue: 40 } })).json().id;
      expect(changes()).toBe(1);
      await app.inject({ method: 'PUT', url: '/api/tags/order', payload: { ids: [...(await tagIds())].reverse() } });
      expect(changes()).toBe(2);
      await app.inject({ method: 'PUT', url: '/api/tags/order', payload: { ids: [id] } });
      expect(changes()).toBe(2);
      await app.inject({ method: 'PATCH', url: `/api/tags/${id}`, payload: { hue: 90 } });
      await app.inject({ method: 'DELETE', url: `/api/tags/${id}` });
      expect(changes()).toBe(4);
    });

    it('refuses a partial list, a duplicate, an unknown id or a malformed body, and changes nothing', async () => {
      await app.inject({ method: 'POST', url: '/api/tags', payload: { name: 'later', hue: 40 } });
      const before = await tagIds();
      expect(before.length).toBeGreaterThanOrEqual(3);
      const reversed = [...before].reverse();
      for (const payload of [
        { ids: reversed.slice(1) },
        { ids: [reversed[0], ...reversed.slice(0, -1)] },
        { ids: [...reversed.slice(0, -1), 9999] },
        { ids: [...reversed, reversed[0]] },
        { ids: reversed.map(String) },
        {},
      ]) {
        const res = await app.inject({ method: 'PUT', url: '/api/tags/order', payload });
        expect(res.statusCode).toBe(400);
        expect(await tagIds()).toEqual(before);
      }
    });
  });

  it('GET /api/tags and /api/tag-rules preserve original snake_case key order (derived projection maps)', async () => {
    const tagsRes = await app.inject({ method: 'GET', url: '/api/tags' });
    expect(Object.keys(tagsRes.json().tags[0])).toEqual([
      'id', 'name', 'hue', 'is_default', 'anchor_x', 'anchor_y', 'position', 'uuid',
    ]);

    await app.inject({
      method: 'POST', url: '/api/tag-rules',
      payload: { tagId: 10, condition: 'path_matches', pattern: '/w/x' },
    });
    const rulesRes = await app.inject({ method: 'GET', url: '/api/tag-rules' });
    expect(Object.keys(rulesRes.json().rules[0])).toEqual([
      'id', 'tag_id', 'position', 'enabled', 'condition', 'pattern',
    ]);
  });

  // A just-launched session has a row (`project_dir: ''`) and no transcript
  // yet — the CLI writes that file a moment later. The first fetch after a
  // launch used to 404 on it, which left a red line in the console on every
  // single launch.
  it('GET /api/sessions/:id/messages returns an empty transcript for a session with no file yet', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/messages' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ messages: [], queued: [], liveNotice: null });
  });

  it('GET /api/images/:ref serves stored bytes with the right type and an immutable cache header', async () => {
    const { app, imageStore } = makeApp();
    // A real PNG signature so the stored file is what the route claims it is.
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(25),
    ]);
    const entry = imageStore.put('image/png', png.toString('base64'))!;

    const res = await app.inject({ method: 'GET', url: `/api/images/${entry.ref}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.rawPayload.equals(png)).toBe(true);
  });

  it('GET /api/images/:ref 404s malformed refs — traversal never reaches the filesystem', async () => {
    const { app } = makeApp();
    for (const ref of ['..%2F..%2Fetc%2Fpasswd', 'abc.png', `${'a'.repeat(64)}.svg`]) {
      const res = await app.inject({ method: 'GET', url: `/api/images/${ref}` });
      expect(res.statusCode).toBe(404);
    }
  });

  it('GET /api/images/:ref 404s a well-formed ref whose file was pruned', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: `/api/images/${'0'.repeat(64)}.png` });
    expect(res.statusCode).toBe(404);
  });

  describe('GET /api/sessions/:id/messages paging', () => {
    function appWithTurns(count: number) {
      const projectsDir = makeTmpDir('msg-routes');
      mkdirSync(join(projectsDir, 'p'), { recursive: true });
      const lines = Array.from({ length: count }, (_, i) =>
        JSON.stringify({
          type: 'user', uuid: `u${i}`, timestamp: new Date(Date.UTC(2026, 8, 9, 14, 0, i)).toISOString(),
          message: { role: 'user', content: `turn ${i}` },
        }),
      );
      writeFileSync(join(projectsDir, 'p', 's1.jsonl'), lines.join('\n') + '\n');
      return makeApp({ projectsDir }).app;
    }
    const texts = (res: { json(): { messages: { text: string }[] } }) =>
      res.json().messages.map((m) => m.text);

    // Orbital's own messages are known by the uuid recorded at delivery, so a
    // transcript read back from the file after any restart still marks them.
    it('marks the user entries a harness sent as Orbital\'s', async () => {
      const projectsDir = makeTmpDir('msg-routes');
      mkdirSync(join(projectsDir, 'p'), { recursive: true });
      const lines = ['u0', 'u1'].map((uuid, i) =>
        JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: `turn ${i}` } }));
      writeFileSync(join(projectsDir, 'p', 's1.jsonl'), lines.join('\n') + '\n');
      const made = makeApp({ projectsDir });
      made.db.insert(harnessMessages).values({ uuid: 'u1', sessionId: 's1', kind: 'advance', stepIndex: 3, at: 1 }).run();
      const messages = (await made.app.inject({ method: 'GET', url: '/api/sessions/s1/messages' })).json().messages;
      expect(messages[0].harnessMessage).toBeUndefined();
      expect(messages[1].harnessMessage).toEqual({ kind: 'advance', step: 3 });
    });

    it('carries the turns the CLI holds unwritten and the live notice on the newest page only', async () => {
      const projectsDir = makeTmpDir('msg-routes');
      mkdirSync(join(projectsDir, 'p'), { recursive: true });
      writeFileSync(join(projectsDir, 'p', 's1.jsonl'),
        JSON.stringify({ type: 'user', uuid: 'u0', message: { role: 'user', content: 'turn 0' } }) + '\n');
      const made = makeApp({ projectsDir });
      const held = [
        { id: 'queued:u0', role: 'user', text: 'turn 0', uuid: 'u0' },
        { id: 'queued:u9', role: 'user', text: 'waits', uuid: 'u9' },
      ];
      made.runner.sentTurns = (_id: string, inFile: (uuid: string) => boolean) => held.filter((t) => !inFile(t.uuid));
      const notice = { id: 'n1', role: 'notice', text: 'Stop hook running', notice: { level: 'info' } };
      made.runner.liveNotice = () => notice;
      const body = (await made.app.inject({ method: 'GET', url: '/api/sessions/s1/messages' })).json();
      // The one the file already has is not queued any more.
      expect(body.queued.map((m: any) => m.id)).toEqual(['queued:u9']);
      expect(body.messages.map((m: any) => m.text)).toEqual(['turn 0']);
      expect(body.liveNotice).toEqual(notice);
      const older = (await made.app.inject({ method: 'GET', url: '/api/sessions/s1/messages?before=u0:0' })).json();
      expect(older).toEqual({ messages: [] });
    });

    it('takes a message the CLI folded into the running turn as in the file, under the uuid it was sent with', async () => {
      const projectsDir = makeTmpDir('msg-routes');
      mkdirSync(join(projectsDir, 'p'), { recursive: true });
      // CLI 2.1.280: no user entry, an attachment under its own uuid.
      writeFileSync(join(projectsDir, 'p', 's1.jsonl'), JSON.stringify({
        type: 'attachment', uuid: 'a7', parentUuid: null, isSidechain: false, timestamp: '2026-09-24T08:58:21.088Z',
        attachment: { type: 'queued_command', prompt: 'and ask if unsure', source_uuid: 'u9', commandMode: 'prompt', origin: { kind: 'human' } },
      }) + '\n');
      const made = makeApp({ projectsDir });
      const held = [{ id: 'queued:u9', role: 'user', text: 'and ask if unsure', uuid: 'u9' }];
      made.runner.sentTurns = (_id: string, inFile: (uuid: string) => boolean) => held.filter((t) => !inFile(t.uuid));
      const body = (await made.app.inject({ method: 'GET', url: '/api/sessions/s1/messages' })).json();
      expect(body.queued).toEqual([]);
      expect(body.messages.map((m: any) => [m.role, m.text, m.uuid, m.sentUuid])).toEqual([['user', 'and ask if unsure', 'a7', 'u9']]);
    });

    it('pages backwards from a cursor, oldest first within the page', async () => {
      const app = appWithTurns(5);
      const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/messages?before=u3:0&limit=2' });
      expect(texts(res)).toEqual(['turn 1', 'turn 2']);
    });

    // Parsed transcripts are cached between pages; a line the CLI appends has
    // to show up on the next read, not be hidden behind the cached parse.
    it('serves what was appended to the transcript since the last read', async () => {
      const projectsDir = makeTmpDir('msg-routes');
      mkdirSync(join(projectsDir, 'p'), { recursive: true });
      const path = join(projectsDir, 'p', 's1.jsonl');
      const turn = (i: number) =>
        JSON.stringify({ type: 'user', uuid: `u${i}`, message: { role: 'user', content: `turn ${i}` } }) + '\n';
      writeFileSync(path, turn(0));
      const { app } = makeApp({ projectsDir });
      expect(texts(await app.inject({ method: 'GET', url: '/api/sessions/s1/messages' }))).toEqual(['turn 0']);
      appendFileSync(path, turn(1));
      expect(texts(await app.inject({ method: 'GET', url: '/api/sessions/s1/messages' }))).toEqual(['turn 0', 'turn 1']);
    });

    // The cursor a launched session's client holds oldest is a live id or the
    // optimistic `local:` first prompt — never a file id. The tail it used to
    // get back was the whole transcript again, under ids its dedupe could not
    // match, printed above the live copy.
    it('answers a cursor the transcript does not contain with an empty page, not the tail', async () => {
      const app = appWithTurns(5);
      for (const before of ['local:1758000000000:1', 's1:7:0']) {
        const res = await app.inject({
          method: 'GET', url: `/api/sessions/s1/messages?before=${encodeURIComponent(before)}`,
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ messages: [] });
      }
    });
  });

  // Spec 2026-09-29-rewind-design § Reading the live branch: the file keeps
  // every abandoned turn, the API returns only the branch that ends at the
  // newest leaf.
  it('GET /api/sessions/:id/messages returns only the live branch of a rewound transcript', async () => {
    const projectsDir = makeTmpDir('msg-routes');
    mkdirSync(join(projectsDir, 'p'), { recursive: true });
    copyFileSync(join(import.meta.dirname, 'fixtures/transcript-rewind-cli.jsonl'), join(projectsDir, 'p', 's1.jsonl'));
    const { app } = makeApp({ projectsDir });
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/messages' });
    const users = (res.json().messages as Array<{ role: string; text?: string }>)
      .filter((m) => m.role === 'user' && m.text)
      .map((m) => m.text);
    expect(users).toEqual([
      'say A (reply with just the letter)',
      'say E (reply with just the letter)',
      'say F (reply with just the letter)',
      'say I (reply with just the letter)',
    ]);
  });

  // Spec 2026-11-09-progress-list-design § Where the state comes from: the
  // client folds its list from these instead of paging the transcript back.
  describe('GET /api/sessions/:id/progress-calls', () => {
    const entry = (type: 'user' | 'assistant', uuid: string, parentUuid: string | null, content: unknown[]) =>
      JSON.stringify({ type, uuid, parentUuid, message: { role: type, content } });
    const use = (id: string, name = PROGRESS_TOOL) => ({ type: 'tool_use', id, name, input: { items: [] } });
    const answer = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: 'ok' });

    it('returns only the live branch\'s progress calls and their results, oldest first, under the messages route\'s ids', async () => {
      const projectsDir = makeTmpDir('msg-routes');
      mkdirSync(join(projectsDir, 'p'), { recursive: true });
      writeFileSync(join(projectsDir, 'p', 's1.jsonl'), [
        entry('user', 'u0', null, [{ type: 'text', text: 'go' }]),
        entry('assistant', 'a1', 'u0', [use('p1'), use('b1', 'Bash')]),
        entry('user', 'u1', 'a1', [answer('p1'), answer('b1')]),
        // Rewound away: the branch that ends at the newest leaf skips it.
        entry('user', 'u2', 'u1', [{ type: 'text', text: 'first try' }]),
        entry('assistant', 'a2', 'u2', [use('gone')]),
        entry('user', 'r2', 'a2', [answer('gone')]),
        entry('user', 'u3', 'u1', [{ type: 'text', text: 'second try' }]),
        entry('assistant', 'a3', 'u3', [use('p2')]),
        entry('user', 'r3', 'a3', [answer('p2')]),
      ].join('\n') + '\n');
      const { app } = makeApp({ projectsDir });
      const body = res200(await app.inject({ method: 'GET', url: '/api/sessions/s1/progress-calls' }));
      expect(body.messages.map((m: any) => [m.role, m.toolUseId])).toEqual([
        ['tool_use', 'p1'], ['tool_result', 'p1'], ['tool_use', 'p2'], ['tool_result', 'p2'],
      ]);
      const page = res200(await app.inject({ method: 'GET', url: '/api/sessions/s1/messages' })).messages;
      for (const m of body.messages) expect(page).toContainEqual(m);
    });

    it('answers an empty list for a session with no file yet, and 404s an unknown session', async () => {
      expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/s1/progress-calls' }))).toEqual({ messages: [] });
      const res = await app.inject({ method: 'GET', url: '/api/sessions/does-not-exist/progress-calls' });
      expect(res.statusCode).toBe(404);
    });
  });

  it('GET /api/sessions/:id/messages still 404s for a session nobody has heard of', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/sessions/does-not-exist/messages' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not found' });
  });

  // ---------------------------------------------------------------------
  // GET /api/sessions/:id/subagents/:toolUseId/messages (task-4 brief).
  // ---------------------------------------------------------------------

  /** Registers `s1`'s agent `k1` (toolUseId `tu1`) as known to `SubagentStore`,
   * the way a real `task_started` would — without this, every route under
   * test would see an agent `SubagentStore` never heard of. */
  function knownAgent() {
    subagents.feedTask('s1', {
      type: 'system', subtype: 'task_started', session_id: 's1',
      task_id: 'k1', tool_use_id: 'tu1', description: 'reviewer', task_type: 'local_agent',
    });
  }

  it('GET .../subagents/:toolUseId/messages 404s for a session nobody has heard of', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/sessions/does-not-exist/subagents/tu1/messages' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not found' });
  });

  it('GET .../subagents/:toolUseId/messages 404s when the session exists but the agent is unknown to the store — the server-restarted case', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/subagents/tu1/messages' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not found' });
  });

  // The important one: a known agent that has not been appended to yet must
  // read as an honest empty panel, not as STREAM LOST. Would fail if the
  // handler were "simplified" to 404-on-missing-buffer.
  it('GET .../subagents/:toolUseId/messages 200s with an empty list for a known agent with no buffer yet', async () => {
    knownAgent();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/subagents/tu1/messages' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ messages: [], droppedCount: 0 });
  });

  it('GET .../subagents/:toolUseId/messages 200s with the buffered messages and droppedCount for a known agent with a buffer', async () => {
    knownAgent();
    subagentTranscripts.append('s1', 'tu1', [
      { id: 'm1', role: 'assistant', text: 'looking' },
      { id: 'm2', role: 'tool_use', toolName: 'Read', toolUseId: 'r1' },
    ]);
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/subagents/tu1/messages' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      messages: [
        { id: 'm1', role: 'assistant', text: 'looking' },
        { id: 'm2', role: 'tool_use', toolName: 'Read', toolUseId: 'r1' },
      ],
      droppedCount: 0,
    });
  });

  it('GET .../subagents/:toolUseId/messages?limit returns the newest n and counts the rest as dropped', async () => {
    knownAgent();
    subagentTranscripts.append('s1', 'tu1', [
      { id: 'm1', role: 'assistant', text: 'one' },
      { id: 'm2', role: 'assistant', text: 'two' },
      { id: 'm3', role: 'assistant', text: 'three' },
    ]);
    const read = async (q: string) =>
      (await app.inject({ method: 'GET', url: `/api/sessions/s1/subagents/tu1/messages${q}` })).json();

    const two = await read('?limit=2');
    expect(two.messages.map((m: any) => m.id)).toEqual(['m2', 'm3']);
    expect(two.droppedCount).toBe(1);

    // A limit at or over the buffer leaves it whole; garbage is ignored.
    for (const q of ['', '?limit=3', '?limit=50', '?limit=abc', '?limit=0', '?limit=-1']) {
      const all = await read(q);
      expect(all.messages.map((m: any) => m.id), q).toEqual(['m1', 'm2', 'm3']);
      expect(all.droppedCount, q).toBe(0);
    }
  });

  it('PATCH /api/sessions/:id and PUT .../tags publish the session on `sessions`', async () => {
    const received = subscribeFake(hub, 'sessions');
    await app.inject({ method: 'PATCH', url: '/api/sessions/s2', payload: { title: 'renamed' } });
    expect(received).toEqual([{ topic: 'sessions', event: 'upsert', session: expect.objectContaining({ id: 's2', title: 'renamed' }) }]);

    received.length = 0;
    await app.inject({ method: 'PUT', url: '/api/sessions/s2/tags', payload: { tagIds: [10] } });
    expect(received).toEqual([{ topic: 'sessions', event: 'upsert', session: expect.objectContaining({ id: 's2', tagIds: [10] }) }]);

    received.length = 0;
    expect((await app.inject({ method: 'PATCH', url: '/api/sessions/nope', payload: { title: 'x' } })).statusCode).toBe(404);
    await app.inject({ method: 'PUT', url: '/api/sessions/nope/tags', payload: { tagIds: [] } });
    expect(received).toEqual([]);
  });

  it('GET .../subagents/:toolUseId/messages 404s an agent whose toolUseId is absent — it can never be addressed this way', async () => {
    // `feed()` (the transcript-only path) never learns a `toolUseId`; only
    // `feedTask()` does, from the SDK's task events.
    subagents.feed('s1', [
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'ag1', name: 'Task', input: { description: 'reviewer' } }],
        },
      },
    ]);
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/subagents/ag1/messages' });
    expect(res.statusCode).toBe(404);
  });

  // Moon dismissal is gone (subagent list spec § 5): a finished moon leaves
  // the map on its own, so there is nothing left for the user to dismiss.
  it('no longer serves POST .../subagents/:agentId/dismiss', async () => {
    knownAgent();
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/subagents/k1/dismiss' });
    expect(res.statusCode).toBe(404);
    expect(received).toEqual([]);
  });

  it('POST /api/sessions starts a web session via the runner', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/p', prompt: 'go', permissionMode: 'acceptEdits' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ sessionId: 'web-9' });
  });

  // The phone types its directory blind: a typo must come back as an answer,
  // not as a session row whose spawn died with ENOENT inside the runner.
  it('POST /api/sessions with requireDirectory 400s a directory that does not exist', async () => {
    const { app, startCalls } = makeApp();
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/definitely/not/here', prompt: 'go', permissionMode: 'acceptEdits', requireDirectory: true },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'no_such_directory' });
    expect(startCalls).toEqual([]);
  });

  it('POST /api/sessions with requireDirectory 400s a relative path and a file', async () => {
    const { app, startCalls } = makeApp();
    const dir = makeTmpDir('reqdir');
    const file = join(dir, 'f.txt');
    writeFileSync(file, 'x');
    for (const cwd of ['relative/dir', file]) {
      const res = await app.inject({
        method: 'POST', url: '/api/sessions',
        payload: { cwd, prompt: 'go', permissionMode: 'acceptEdits', requireDirectory: true },
      });
      expect(res.statusCode, cwd).toBe(400);
      expect(res.json()).toEqual({ error: 'no_such_directory' });
    }
    expect(startCalls).toEqual([]);
  });

  it('POST /api/sessions with requireDirectory starts in a directory that exists', async () => {
    const { app, startCalls } = makeApp();
    const dir = makeTmpDir('reqdir');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: dir, prompt: 'go', permissionMode: 'acceptEdits', requireDirectory: true },
    });
    expect(res.statusCode).toBe(201);
    expect(startCalls[0].cwd).toBe(dir);
  });

  it('POST /api/sessions without requireDirectory does not check the directory', async () => {
    const { app } = makeApp();
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/definitely/not/here', prompt: 'go', permissionMode: 'acceptEdits' },
    });
    expect(res.statusCode).toBe(201);
  });

  it('POST /api/sessions expands a ~ cwd before the runner and the row see it', async () => {
    // The New Session dialog prefills its directory field from
    // `default_project_dir`, a hand-typed setting that routinely holds
    // `~/...`. A literal tilde reaches the SDK as a directory that does not
    // exist: the spawn fails with ENOENT inside the runner's pump, and the
    // user is left with a session row whose session never ran.
    const { app, db, startCalls } = makeApp();
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '~/Projects/slothworks/atlas', prompt: 'go', permissionMode: 'acceptEdits' },
    });
    expect(res.statusCode).toBe(201);
    expect(startCalls[0].cwd).toBe(`${homedir()}/Projects/slothworks/atlas`);
    // Stored expanded too, or `/api/projects` lists the same directory twice,
    // once per spelling, and the per-project model memory splits with it.
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 'web-9')).get() as SessionRow;
    expect(row.cwd).toBe(`${homedir()}/Projects/slothworks/atlas`);
  });

  // `auto` is the SDK's unattended mode, added to Orbital's union with the
  // permission-mode dots. The column is untyped text, so nothing but this
  // test catches the union and the route body type drifting apart again.
  it('POST /api/sessions accepts auto and round-trips it onto the row', async () => {
    const { app, db, startCalls } = makeApp();
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/p', prompt: 'go', permissionMode: 'auto' },
    });
    expect(res.statusCode).toBe(201);
    expect(startCalls[0].permissionMode).toBe('auto');
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 'web-9')).get() as SessionRow;
    expect(row.permission_mode).toBe('auto');
  });

  it('POST /api/sessions publishes an upsert on the sessions topic (I3)', async () => {
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/p', prompt: 'go', permissionMode: 'acceptEdits' },
    });
    expect(res.statusCode).toBe(201);
    const upserts = received.filter((r) => r.event === 'upsert');
    expect(upserts).toHaveLength(1);
    // The fake Runner holds no process, and nobody has ended it: `idle`.
    expect(upserts[0].session).toMatchObject({ id: 'web-9', status: 'idle' });
  });

  it('stores the requested model when launching a session', async () => {
    const { app, db, startCalls } = makeApp();
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/w/z', prompt: 'go', permissionMode: 'acceptEdits', model: 'opus[1m]' },
    });
    expect(res.statusCode).toBe(201);
    expect(startCalls[0].model).toBe('opus[1m]');
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 'web-9')).get() as SessionRow;
    expect(row.model).toBe('opus[1m]');
  });

  it('exposes model and resolvedModel on the API shape', async () => {
    const { app, db } = makeApp();
    db.update(sessions).set({ model: 'sonnet', resolvedModel: 'claude-sonnet-5' }).where(eq(sessions.id, 's1')).run();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1' });
    expect(res.json().session).toMatchObject({ model: 'sonnet', resolvedModel: 'claude-sonnet-5' });
  });

  it('exposes contextUsedTokens, null for a session nothing ever measured', async () => {
    // A terminal session has no usage to read, so its arc is not "0 %" — it
    // is absent (spec context-fill-arc § Where the number comes from).
    const { app, db } = makeApp();
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/s2' })).session)
      .toMatchObject({ contextUsedTokens: null });

    db.update(sessions).set({ contextUsedTokens: 124_400 }).where(eq(sessions.id, 's1')).run();
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/s1' })).session)
      .toMatchObject({ contextUsedTokens: 124_400 });
  });

  it('POST /sessions/:id/messages revives an ended session via resume', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s2/messages', payload: { text: 'wake up' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, revived: true });
    expect(startCalls.at(-1)).toMatchObject({ resume: 's2', prompt: 'wake up', cwd: '/w/y' });
  });

  it('revives a session on the model it was launched with', async () => {
    const { app, db, startCalls } = makeApp();
    db.update(sessions).set({ model: 'haiku' }).where(eq(sessions.id, 's2')).run();
    await app.inject({ method: 'POST', url: '/api/sessions/s2/messages', payload: { text: 'again' } });
    expect(startCalls[0]).toMatchObject({ resume: 's2', model: 'haiku' });
  });

  it('POST /sessions/:id/messages revive publishes an upsert with status "working" on the sessions topic (F1)', async () => {
    // The runner reports the revived session as 'working' once start() has
    // registered it — mirrors a real runner picking the resumed session up.
    runner.status = (id: string) => (id === 's2' ? 'working' : undefined);
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s2/messages', payload: { text: 'wake up' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, revived: true });
    const upserts = received.filter((r) => r.event === 'upsert' && r.session.id === 's2');
    expect(upserts).toHaveLength(1);
    expect(upserts[0].session).toMatchObject({ id: 's2', status: 'working' });
  });

  it('revive flips a terminal session to source "web"', async () => {
    // The contract `web/src/lib/types.ts` documents on `isReadOnly`: continue
    // resumes an ended terminal session as Orbital's own. Without the flip the
    // revived session is {source: 'terminal', status: live} — exactly the
    // shape the composer refuses input on, locking the session read-only.
    runner.status = (id: string) => (id === 's2' ? 'working' : undefined);
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s2/messages', payload: { text: 'wake up' },
    });
    expect(res.statusCode).toBe(200);
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's2')).get() as SessionRow;
    expect(row.source).toBe('web');
    const upsert = received.find((r) => r.event === 'upsert' && r.session.id === 's2');
    expect(upsert.session).toMatchObject({ source: 'web', status: 'working' });
  });

  // The SDK does not replay a turn Orbital sends, and only the sending client
  // holds its own copy — so every other window, and a phone, would not see
  // the message until the transcript was read again.
  it('POST /sessions/:id/messages publishes the sent turn on the session topic, images included', async () => {
    const { app, runner, hub, imageStore } = makeApp();
    runner.send = () => 'u-sent';
    const image = imageStore.putBytes('image/png', Buffer.from('fake png bytes'))!;
    const received = subscribeFake(hub, 'session:s2');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s2/messages', payload: { text: 'from the phone', attachments: [image.ref] },
    });
    expect(res200(res)).toMatchObject({ ok: true, uuid: 'u-sent' });
    const turns = received.filter((r) => r.event === 'message' && r.message.role === 'user');
    expect(turns).toHaveLength(1);
    expect(turns[0].message).toMatchObject({ role: 'user', text: 'from the phone', uuid: 'u-sent', images: [image] });
  });

  it('POST /sessions/:id/messages publishes no turn when the text only settled a parked decision', async () => {
    const { app, runner, hub } = makeApp();
    runner.send = () => null;
    const received = subscribeFake(hub, 'session:s2');
    res200(await app.inject({ method: 'POST', url: '/api/sessions/s2/messages', payload: { text: 'yes' } }));
    expect(received.filter((r) => r.event === 'message')).toEqual([]);
  });

  it('POST /sessions/:id/messages 409s for a live terminal session', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s1/messages', payload: { text: 'hi' },
    });
    expect(res.statusCode).toBe(409); // s1 is live in the registry fake
  });

  it('POST /sessions/:id/messages 404s for an unknown session', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/does-not-exist/messages', payload: { text: 'hi' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('registry upsert publishes REST-shaped session on the sessions topic', () => {
    const received = subscribeFake(hub, 'sessions');
    const live = {
      sessionId: 's1', pid: 1, cwd: '/w/x', name: 'auth fix',
      status: 'working' as const, kind: 'claude', startedAt: 0, updatedAt: 500,
    };
    publishLiveSession({ hub, db, registry: registry, runner: runner, subagents, backgroundTasks: new BackgroundTaskStore(), recentTools: new RecentToolsStore(), git: gitStore, ide: ideStore, branchStatus: branchStatusStore }, live);
    const upserts = received.filter((r) => r.event === 'upsert');
    expect(upserts).toHaveLength(1);
    expect(upserts[0].session).toMatchObject({ id: 's1', status: 'working', tagIds: [10] });
  });

  it('registry upsert for a session with no DB row falls back to the live-only shape', () => {
    const received = subscribeFake(hub, 'sessions');
    const live = {
      sessionId: 'term-9', pid: 1, cwd: '/w/z', name: 'untracked',
      status: 'idle' as const, kind: 'claude', startedAt: 0, updatedAt: 700,
    };
    publishLiveSession({ hub, db, registry: registry, runner: runner, subagents, backgroundTasks: new BackgroundTaskStore(), recentTools: new RecentToolsStore(), git: gitStore, ide: ideStore, branchStatus: branchStatusStore }, live);
    const upserts = received.filter((r) => r.event === 'upsert');
    expect(upserts).toHaveLength(1);
    expect(upserts[0].session).toMatchObject({
      id: 'term-9', cwd: '/w/z', title: 'untracked', source: 'terminal',
      status: 'idle', tagIds: [], lastAt: 700,
    });
  });

  // A selection drag in a big workspace used to republish every session ever
  // run there (audit resource-usage-pass-2026-09-24, finding 4).
  it('a directory change republishes live sessions and open ones, not every ended one', () => {
    const ctx = { hub, db, registry, runner, subagents, backgroundTasks: new BackgroundTaskStore(), recentTools: new RecentToolsStore(), git: gitStore, ide: ideStore, branchStatus: branchStatusStore };
    db.insert(sessions)
      .values({ id: 's3', projectDir: 'p', cwd: '/w/x', title: 'ended', lastAt: 50, source: 'web' })
      .run();
    const received = subscribeFake(hub, 'sessions');
    const upserted = () => received.filter((r) => r.event === 'upsert').map((r) => r.session.id).sort();

    // s1 is live in the registry fake; s2 and s3 ended long ago.
    republishCwds(ctx, ['/w/x', '/w/y']);
    expect(upserted()).toEqual(['s1']);

    // A window with s3 open shows its branch and sends its selection.
    received.length = 0;
    subscribeFake(hub, 'session:s3');
    republishCwds(ctx, ['/w/x', '/w/y']);
    expect(upserted()).toEqual(['s1', 's3']);

    // A session Orbital's runner owns counts as live without the registry.
    received.length = 0;
    runner.status = (id: string) => (id === 's2' ? 'idle' : undefined);
    republishCwds(ctx, ['/w/y']);
    expect(upserted()).toEqual(['s2']);
  });

  it('GET /api/models serves the catalog', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/models' });
    expect(res.statusCode).toBe(200);
    expect(res.json().models[0]).toMatchObject({ value: 'sonnet', family: 'Sonnet', contextWindow: 200_000 });
  });

  it('GET /api/models serves the learned context windows beside the catalog', async () => {
    // The client's exact-resolved-id fallback denominator — a session whose
    // resolved model matches no catalog row would otherwise have no window
    // at all (fix: revived-session-shows-no-context-gauge).
    const res = await app.inject({ method: 'GET', url: '/api/models' });
    expect(res.json().contextWindows).toEqual({ 'claude-fable-5': 1_000_000 });
  });

  it('GET /api/models lists the directory\'s recent models, newest first, once each', async () => {
    // Spec 2026-11-27-recent-model-cards-design § Which models are recent:
    // the requested value when Orbital started it, the resolved id from the
    // terminal, nothing from another account's sessions.
    db.insert(sessions).values([
      { id: 'r1', projectDir: '', cwd: '/w/r', source: 'web', lastAt: 900, model: 'opus[1m]', resolvedModel: 'claude-opus-5-5[1m]' },
      { id: 'r2', projectDir: '', cwd: '/w/r', source: 'cli', lastAt: 800, resolvedModel: 'claude-fable-5-2' },
      { id: 'r3', projectDir: '', cwd: '/w/r', source: 'web', lastAt: 700, model: 'opus[1m]' },
      { id: 'r4', projectDir: '', cwd: '/w/r', source: 'web', lastAt: 950, model: 'haiku', claudeDirId: 2 },
      { id: 'r5', projectDir: '', cwd: '/w/r', source: 'cli', lastAt: 600 },
    ]).run();
    const res = await app.inject({ method: 'GET', url: '/api/models' });
    expect(res.json().recentModels.slice(0, 2)).toEqual(['opus[1m]', 'claude-fable-5-2']);
    expect(res.json().recentModels).not.toContain('haiku');
  });

  it('POST /api/models/validate rejects a body that is not one model id', async () => {
    const { app, modelCatalog } = makeApp();
    for (const payload of [{}, { model: '' }, { model: '   ' }, { model: 42 }, { model: 'claude opus' }, { model: 'x'.repeat(101) }]) {
      const res = await app.inject({ method: 'POST', url: '/api/models/validate', payload });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'model is required' });
    }
    expect(modelCatalog.validate).not.toHaveBeenCalled();
  });

  it('POST /api/models/validate passes the catalog\'s answer through, trimmed id in', async () => {
    const { app, modelCatalog } = makeApp();
    modelCatalog.validate.mockResolvedValueOnce({ ok: false, model: 'claude-opus-nope', reason: 'no such model' } as any);
    const res = await app.inject({ method: 'POST', url: '/api/models/validate', payload: { model: ' claude-opus-nope ' } });
    expect(res200(res)).toEqual({ ok: false, model: 'claude-opus-nope', reason: 'no such model' });
    expect(modelCatalog.validate).toHaveBeenCalledWith('claude-opus-nope');
  });

  it('a custom model id is stored as the default and handed to a new session unchanged', async () => {
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { default_model: 'claude-opus-4-6' } });
    expect((await app.inject({ method: 'GET', url: '/api/settings' })).json().default_model).toBe('claude-opus-4-6');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/w/x', prompt: 'hi', permissionMode: 'default', model: 'claude-opus-4-6' },
    });
    expect(res.statusCode).toBe(201);
    expect(startCalls.at(-1).model).toBe('claude-opus-4-6');
  });

  it('GET and PATCH /api/settings', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(res.json().default_permission_mode).toBe('acceptEdits');
    await app.inject({
      method: 'PATCH', url: '/api/settings', payload: { confirm_before_clear: 'false' },
    });
    const after = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(after.json().confirm_before_clear).toBe('false');
  });

  it('PATCH /api/settings stamps a shared key only when its value changes, and never a per-device one', async () => {
    let now = 100;
    const pushed: string[][] = [];
    const { app: shared, db: sharedDb } = makeApp({
      sharedSettings: (db) => {
        const store = new SharedSettingsStore(db, () => 'self', () => now);
        return {
          partner: () => false, heardFrom: () => {}, grantsChanged: () => {}, list: () => store.list(), listTags: () => [], receive: () => {},
          changedLocally: (keys) => {
            pushed.push(keys);
            store.stampLocal(keys);
          },
          tagChangedLocally: () => {}, tagDeletedLocally: () => {},
        };
      },
    });
    const stamp = (key: string) => sharedDb.select().from(settingsTable).where(eq(settingsTable.key, key)).get()?.stampAt;
    await shared.inject({ method: 'PATCH', url: '/api/settings', payload: { default_model: 'opus', sidebar_width: '420' } });
    expect(stamp('default_model')).toBe(100);
    expect(stamp('sidebar_width')).toBe(0);
    now = 200;
    // Saved again at the value it holds: not a change, not stamped.
    await shared.inject({ method: 'PATCH', url: '/api/settings', payload: { default_model: 'opus' } });
    expect(stamp('default_model')).toBe(100);
    expect(pushed).toEqual([['default_model', 'sidebar_width'], []]);
  });

  it('GET /api/settings/:key/stamp says when and where a shared value changed, and nothing of a per-device one', async () => {
    const { app: shared, db: sharedDb } = makeApp({
      sharedSettings: (db) => {
        const store = new SharedSettingsStore(db, () => 'self', () => 100);
        return {
          partner: () => false, heardFrom: () => {}, grantsChanged: () => {}, list: () => store.list(), listTags: () => [], receive: () => {},
          changedLocally: (keys) => { store.stampLocal(keys); },
          tagChangedLocally: () => {}, tagDeletedLocally: () => {},
        };
      },
    });
    const get = async (key: string) => shared.inject({ method: 'GET', url: `/api/settings/${key}/stamp` });
    // Never set: the seeded value, with no stamp; held by this device.
    expect((await get('update_channel')).json()).toEqual({ value: 'stable', at: null, origin: 'self' });
    // Changed here: stamped now, with this device's id.
    await shared.inject({ method: 'PATCH', url: '/api/settings', payload: { update_channel: 'experimental' } });
    expect((await get('update_channel')).json()).toEqual({ value: 'experimental', at: 100, origin: 'self' });
    // Taken from a member: its id.
    sharedDb.update(settingsTable).set({ stampAt: 50, stampOrigin: 'LAPTOP' }).where(eq(settingsTable.key, 'update_channel')).run();
    expect((await get('update_channel')).json()).toEqual({ value: 'experimental', at: 50, origin: 'LAPTOP' });
    // A value from before the group stamped it, or one taken at joining: no day.
    sharedDb.update(settingsTable).set({ stampAt: -1 }).where(eq(settingsTable.key, 'update_channel')).run();
    expect((await get('update_channel')).json().at).toBeNull();
    expect((await get('sidebar_width')).statusCode).toBe(404);
    // Without shared settings (no device id yet, say): the value, and nothing known of its change.
    const { app: alone } = makeApp();
    expect((await alone.inject({ method: 'GET', url: '/api/settings/update_channel/stamp' })).json())
      .toEqual({ value: 'stable', at: null, origin: null });
  });

  it('a tag create, rename, recolour or delete is stamped and pushed; an anchor move or an unchanged name is not', async () => {
    let now = 100;
    const pushed: StampedTag[][] = [];
    const { app: shared, db: sharedDb } = makeApp({
      sharedSettings: (db) => {
        const tagStore = new SharedTagsStore(db, () => 'self', () => now);
        return {
          partner: () => false, heardFrom: () => {}, grantsChanged: () => {}, list: () => ({}), listTags: () => tagStore.list(), receive: () => {}, changedLocally: () => {},
          tagChangedLocally: (id) => { pushed.push([tagStore.stampLocal(id)!]); },
          tagDeletedLocally: (uuid, name) => { pushed.push([tagStore.tombstone(uuid, name)!]); },
        };
      },
    });
    const created = await shared.inject({ method: 'POST', url: '/api/tags', payload: { name: 'ops', hue: 10 } });
    const id = created.json().id as number;
    const row = () => sharedDb.select().from(tags).where(eq(tags.id, id)).get()!;
    expect(row()).toMatchObject({ stampAt: 100, stampOrigin: '' });
    expect(row().uuid).toMatch(/^[0-9a-f-]{36}$/);
    now = 200;
    await shared.inject({ method: 'PATCH', url: `/api/tags/${id}`, payload: { anchor_x: 4, anchor_y: 5 } });
    await shared.inject({ method: 'PATCH', url: `/api/tags/${id}`, payload: { name: 'ops' } });
    expect(row().stampAt).toBe(100);
    await shared.inject({ method: 'PATCH', url: `/api/tags/${id}`, payload: { hue: 40 } });
    expect(row().stampAt).toBe(200);
    // The stamps stay out of the list the app reads.
    const listed = (await shared.inject({ method: 'GET', url: '/api/tags' })).json().tags as Record<string, unknown>[];
    expect(listed.find((t) => t.id === id)).not.toHaveProperty('stamp_at');
    now = 300;
    const uuid = row().uuid;
    await shared.inject({ method: 'DELETE', url: `/api/tags/${id}` });
    // The default cannot be deleted, so nothing travels for it.
    const def = sharedDb.select().from(tags).where(eq(tags.isDefault, 1)).get()!;
    await shared.inject({ method: 'DELETE', url: `/api/tags/${def.id}` });
    expect(pushed.map((p) => p[0])).toEqual([
      expect.objectContaining({ name: 'ops', hue: 10, at: 100, origin: 'self' }),
      expect.objectContaining({ name: 'ops', hue: 40, at: 200 }),
      { uuid, name: 'ops', hue: 0, isDefault: false, at: 300, origin: 'self', deleted: true },
    ]);
  });

  it('a session\'s own change of a shared setting stays on this device, its tag change goes to the group', async () => {
    const calls: string[] = [];
    const { app: shared, db: sharedDb } = makeApp({
      controlKey: 'session-key',
      sharedSettings: () => ({
        partner: () => false, heardFrom: () => {}, grantsChanged: () => {}, list: () => ({}), listTags: () => [], receive: () => {},
        changedLocally: (keys) => { calls.push(`settings ${keys.join(',')}`); },
        tagChangedLocally: (id) => { calls.push(`tag ${id}`); },
        tagDeletedLocally: (_uuid, name) => { calls.push(`delete ${name}`); },
      }),
    });
    const session = { [CONTROL_HEADER]: 'session-key' };
    await shared.inject({ method: 'PATCH', url: '/api/settings', payload: { default_model: 'opus' }, headers: session });
    const created = await shared.inject({ method: 'POST', url: '/api/tags', payload: { name: 'ops', hue: 10 }, headers: session });
    const id = created.json().id as number;
    await shared.inject({ method: 'PATCH', url: `/api/tags/${id}`, payload: { hue: 40 }, headers: session });
    await shared.inject({ method: 'DELETE', url: `/api/tags/${id}`, headers: session });
    expect(calls).toEqual([`tag ${id}`, `tag ${id}`, 'delete ops']);
    const row = sharedDb.select().from(settingsTable).where(eq(settingsTable.key, 'default_model')).get();
    expect(row).toMatchObject({ value: 'opus', stampAt: 0 });
    // A wrong key is not a session's: the user's own change travels.
    await shared.inject({ method: 'PATCH', url: '/api/settings', payload: { default_model: 'haiku' }, headers: { [CONTROL_HEADER]: 'guessed' } });
    expect(calls).toEqual([`tag ${id}`, `tag ${id}`, 'delete ops', 'settings default_model']);
  });

  it('GET /api/settings leaves every remote_ key out for a member', async () => {
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_secret: 's3cret', theme: 'desk' } });
    const own = (await app.inject({ method: 'GET', url: '/api/settings' })).json();
    expect(own).toMatchObject({ remote_relay_secret: 's3cret', theme: 'desk' });
    const member = (await app.inject({ method: 'GET', url: '/api/settings', headers: { [DEVICE_HEADER]: 'peer' } })).json();
    expect(member.theme).toBe('desk');
    expect(Object.keys(member).filter((k) => k.startsWith('remote_'))).toEqual([]);
  });

  it('seeds Download updates automatically off, and saves it', async () => {
    const read = async () => (await app.inject({ method: 'GET', url: '/api/settings' })).json().update_auto_download;
    expect(await read()).toBe('false');
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { update_auto_download: 'true' } });
    expect(await read()).toBe('true');
  });

  // Spec 2026-10-08-notifications-off-by-default-design § 3: any notification
  // setting changed ends the tip for good; anything else leaves it offered.
  it('PATCH /api/settings ends the notifications tip when a notification row changes', async () => {
    const tip = async () => (await app.inject({ method: 'GET', url: '/api/settings' })).json().notify_tip;
    expect(await tip()).toBe('pending');
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { confirm_before_clear: 'false' } });
    // Saving a row at the value it already holds is not a change either.
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { notify_sound: 'false' } });
    expect(await tip()).toBe('pending');
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { notify_only_when_background: 'false' } });
    expect(await tip()).toBe('ended');
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { notify_only_when_background: 'true' } });
    expect(await tip()).toBe('ended');
  });

  describe('GET /api/session-instructions/tips', () => {
    // Spec 2026-09-30-session-instructions-design § 4: the preview shows what
    // the running server sends, so the route and the composer share one list.
    it('returns the shipped tips in the order the composer emits them', async () => {
      const { app } = makeApp();
      const res = await app.inject({ method: 'GET', url: '/api/session-instructions/tips' });
      expect(res.statusCode).toBe(200);
      const { tips } = res.json<{ tips: { id: string; title: string; text: string }[] }>();
      expect(tips.map((t) => t.id)).toEqual(SESSION_TIPS.map((t) => t.id));
      const appendix = composeAppendix({ tipsOn: true, commentary: false, customOn: false, customText: '' });
      expect(appendix).toBe([SESSION_CONTEXT, ...SESSION_RULES, ...tips.map((t) => t.text)].join('\n\n'));
      for (const tip of tips) {
        expect(tip.title.length).toBeGreaterThan(0);
        expect(tip.text.length).toBeGreaterThan(0);
      }
    });

    it('seeds the three instruction rows with their defaults', async () => {
      const { app } = makeApp();
      const settings = (await app.inject({ method: 'GET', url: '/api/settings' })).json();
      expect(settings.session_instructions_tips).toBe('true');
      expect(settings.session_instructions_custom).toBe('true');
      expect(settings.session_instructions_custom_text).toBe('');
    });
  });

  it('POST /api/sessions/:id/end stops the process, with the stamp already written', async () => {
    // What the row says at the moment of the stop is what the release gets
    // announced with, so the stamp has to be there first.
    const stampAtStop: Array<number | null> = [];
    runner.stop = async (id: string) => {
      const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
      stampAtStop.push(row.ended_at);
    };
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/end' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(stampAtStop).toEqual([expect.any(Number)]);
  });

  it('POST /api/sessions/:id/end stamps ended_at and publishes the session as ended', async () => {
    db.update(sessions).set({ source: 'web' }).where(eq(sessions.id, 's2')).run();
    const received = subscribeFake(hub, 'sessions');
    const before = Date.now();
    await app.inject({ method: 'POST', url: '/api/sessions/s2/end' });
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's2')).get() as SessionRow;
    expect(row.ended_at).toBeGreaterThanOrEqual(before);
    expect(received).toContainEqual(
      expect.objectContaining({ event: 'upsert', session: expect.objectContaining({ id: 's2', status: 'ended' }) }),
    );
  });

  it('POST /api/sessions/:id/end 404s an unknown session without touching the runner', async () => {
    const ended: string[] = [];
    runner.stop = async (id: string) => { ended.push(id); };
    const res = await app.inject({ method: 'POST', url: '/api/sessions/nope/end' });
    expect(res.statusCode).toBe(404);
    expect(ended).toEqual([]);
  });

  // Clear keeps what it cleared (spec 2026-10-05-mobile-next-design § 4
  // Server, Decision 7): folder, model, mode and tags, whatever the old
  // inherit settings and the defaults say.
  it('POST /api/sessions/:id/clear with startNew keeps the folder, model, mode and tags', async () => {
    const { app, db, startCalls } = makeApp();
    db.update(sessions).set({ model: 'haiku', source: 'web' }).where(eq(sessions.id, 's1')).run();
    await app.inject({
      method: 'PATCH', url: '/api/settings',
      payload: {
        inherit_permission_mode: 'false', inherit_tags: 'false',
        default_permission_mode: 'plan', default_model: 'sonnet',
      },
    });
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/clear', payload: { startNew: true } });
    expect(res.json()).toMatchObject({ sessionId: 'web-9' });
    expect(startCalls).toEqual([expect.objectContaining({ cwd: '/w/x', permissionMode: 'acceptEdits', model: 'haiku' })]);
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 'web-9')).get() as SessionRow;
    expect(row).toMatchObject({ cwd: '/w/x', permission_mode: 'acceptEdits', model: 'haiku' });
    const created = (await app.inject({ method: 'GET', url: '/api/sessions/web-9' })).json().session;
    expect(created.tagIds).toEqual([10]);
  });

  it('POST /api/sessions/:id/clear keeps a session on the default model, and gives one with no mode the default mode', async () => {
    const { app, db, startCalls } = makeApp();
    db.update(sessions).set({ source: 'web' }).where(eq(sessions.id, 's2')).run();
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { default_permission_mode: 'plan', default_model: 'sonnet' } });
    await app.inject({ method: 'POST', url: '/api/sessions/s2/clear', payload: { startNew: true } });
    expect(startCalls[0].model).toBeUndefined();
    expect(startCalls[0].permissionMode).toBe('plan');
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 'web-9')).get() as SessionRow;
    expect(row).toMatchObject({ model: null, permission_mode: 'plan' });
  });

  it('POST /api/sessions/:id/clear keeps a rule tag the user took off taken off', async () => {
    const { app, db } = makeApp();
    db.update(sessions).set({ source: 'web' }).where(eq(sessions.id, 's2')).run();
    const ruleTagId = (await app.inject({ method: 'POST', url: '/api/tags', payload: { name: 'ruletag', hue: 5 } })).json().id;
    await app.inject({ method: 'POST', url: '/api/tag-rules', payload: { tagId: ruleTagId, condition: 'path_matches', pattern: '/w/y' } });
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s2' })).json().session.tagIds).toEqual([ruleTagId]);
    await app.inject({ method: 'PUT', url: '/api/sessions/s2/tags', payload: { tagIds: [] } });
    const cleared = (await app.inject({ method: 'GET', url: '/api/sessions/s2' })).json().session.tagIds;
    expect(cleared).not.toContain(ruleTagId);

    await app.inject({ method: 'POST', url: '/api/sessions/s2/clear', payload: { startNew: true } });
    expect((await app.inject({ method: 'GET', url: '/api/sessions/web-9' })).json().session.tagIds).toEqual(cleared);
  });

  it('POST /api/sessions/:id/clear with startNew publishes an upsert for the new session on the sessions topic', async () => {
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s1/clear',
      payload: { startNew: true },
    });
    expect(res.statusCode).toBe(200);
    const newId = res.json().sessionId;
    const upserts = received.filter((r) => r.event === 'upsert' && r.session.id === newId);
    expect(upserts).toHaveLength(1);
    expect(upserts[0].session).toMatchObject({ id: newId, source: 'web' });
    // Lineage is gone (spec 2026-09-24-sessions-end-only-by-hand-design § 4):
    // the new session carries no link back to the one it replaced.
    expect(upserts[0].session).not.toHaveProperty('parentId');
  });

  it('POST /api/sessions/:id/clear stamps ended_at on the old session, not the new one', async () => {
    db.update(sessions).set({ source: 'web' }).where(eq(sessions.id, 's2')).run();
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s2/clear', payload: { startNew: true },
    });
    const rowOf = (id: string) =>
      db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
    expect(typeof rowOf('s2').ended_at).toBe('number');
    expect(rowOf(res.json().sessionId).ended_at).toBeNull();
    expect(received).toContainEqual(
      expect.objectContaining({ event: 'upsert', session: expect.objectContaining({ id: 's2', status: 'ended' }) }),
    );
  });

  it('POST /api/sessions/:id/clear without startNew still stamps ended_at', async () => {
    await app.inject({ method: 'POST', url: '/api/sessions/s2/clear', payload: {} });
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's2')).get() as SessionRow;
    expect(typeof row.ended_at).toBe('number');
  });

  it('switches the model of a live session', async () => {
    const { app, db, runner } = makeApp();
    const calls: Array<[string, string]> = [];
    (runner as any).setModel = async (id: string, model: string) => { calls.push([id, model]); };
    (runner as any).status = (id: string) => (id === 's2' ? 'needs_input' : undefined);
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s2/model', payload: { model: 'haiku' } });
    expect(res.statusCode).toBe(200);
    expect(calls).toEqual([['s2', 'haiku']]);
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's2')).get() as SessionRow;
    expect(row.model).toBe('haiku');
  });

  it('records the model of an ended session without touching the runner', async () => {
    const { app, db, runner } = makeApp();
    let called = false;
    (runner as any).setModel = async () => { called = true; };
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s2/model', payload: { model: 'sonnet' } });
    expect(res.statusCode).toBe(200);
    expect(called).toBe(false);
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's2')).get() as SessionRow;
    expect(row.model).toBe('sonnet');
  });

  it('switches the permission mode of a live session', async () => {
    const { app, db, runner } = makeApp();
    const calls: Array<[string, string]> = [];
    (runner as any).setPermissionMode = async (id: string, mode: string) => { calls.push([id, mode]); };
    (runner as any).status = (id: string) => (id === 's2' ? 'working' : undefined);
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s2/permission-mode', payload: { mode: 'bypassPermissions' } });
    expect(res.statusCode).toBe(200);
    expect(calls).toEqual([['s2', 'bypassPermissions']]);
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's2')).get() as SessionRow;
    expect(row.permission_mode).toBe('bypassPermissions');
  });

  it('records the permission mode of an ended session without touching the runner', async () => {
    const { app, db, runner } = makeApp();
    let called = false;
    (runner as any).setPermissionMode = async () => { called = true; };
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s2/permission-mode', payload: { mode: 'plan' } });
    expect(res.statusCode).toBe(200);
    expect(called).toBe(false);
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's2')).get() as SessionRow;
    expect(row.permission_mode).toBe('plan');
  });

  it('rejects a permission mode Orbital does not offer', async () => {
    const { app } = makeApp();
    for (const mode of ['default', 'dontAsk', '', 42, undefined]) {
      const res = await app.inject({ method: 'POST', url: '/api/sessions/s2/permission-mode', payload: { mode } });
      expect(res.statusCode).toBe(400);
    }
  });

  it('refuses to change the permission mode of a session live in a terminal', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/permission-mode', payload: { mode: 'plan' } });
    expect(res.statusCode).toBe(409);
  });

  it('refuses to switch a session that is live in a terminal', async () => {
    const { app, db } = makeApp();
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/model', payload: { model: 'haiku' } });
    expect(res.statusCode).toBe(409);
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's1')).get() as SessionRow;
    expect(row.model).toBeNull();
  });

  it('404s for an unknown session', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'POST', url: '/api/sessions/nope/model', payload: { model: 'haiku' } });
    expect(res.statusCode).toBe(404);
  });

  // Spec 2026-10-21-take-over-terminal-session-design.
  describe('POST /api/sessions/:id/take-over', () => {
    function rowOf(db: any, id: string) {
      return db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
    }

    it('ends the CLI and Orbital\'s own process, and makes the session Orbital\'s', async () => {
      const ended: number[] = [];
      const { app, db, registry, runner } = makeApp({
        endCli: async (pid) => {
          // The row is Orbital's before the CLI is signalled: the watcher may
          // hear it leave first, and its remove must republish, not remove.
          expect(rowOf(db, 's1').source).toBe('web');
          ended.push(pid);
          return 'ended';
        },
      });
      db.update(sessions).set({ endedAt: 5 }).where(eq(sessions.id, 's1')).run();
      const dropped: string[] = [];
      registry.drop = (id: string) => dropped.push(id);
      registry.rescan = () => { registry.get = () => undefined; };
      const stopped: string[] = [];
      runner.stopAndWait = async (id: string) => { stopped.push(id); };
      res200(await app.inject({ method: 'POST', url: '/api/sessions/s1/take-over' }));
      expect(ended).toEqual([4242]);
      expect(dropped).toEqual(['s1']);
      expect(stopped).toEqual(['s1']);
      const row = rowOf(db, 's1');
      expect(row.source).toBe('web');
      expect(row.ended_at).toBeNull();
      const session = res200(await app.inject({ method: 'GET', url: '/api/sessions/s1' })).session;
      expect(session).toMatchObject({ source: 'web', status: 'idle' });
    });

    it('takes over a session whose terminal let go first, signalling nothing', async () => {
      const { app, db } = makeApp();
      res200(await app.inject({ method: 'POST', url: '/api/sessions/s2/take-over' }));
      expect(rowOf(db, 's2').source).toBe('web');
    });

    it('drops a stale entry whose pid is no longer a CLI, signalling nothing', async () => {
      const { app, db, registry } = makeApp({ endCli: async () => 'not_claude' });
      const dropped: string[] = [];
      registry.drop = (id: string) => dropped.push(id);
      res200(await app.inject({ method: 'POST', url: '/api/sessions/s1/take-over' }));
      expect(dropped).toEqual(['s1']);
      expect(rowOf(db, 's1').source).toBe('web');
    });

    it('never signals a pid another session\'s entry names', async () => {
      const { app, registry } = makeApp();
      registry.all = () => [{ sessionId: 's1', pid: 4242, status: 'idle' }, { sessionId: 'other', pid: 4242, status: 'idle' }];
      // makeApp's endCli throws if called.
      res200(await app.inject({ method: 'POST', url: '/api/sessions/s1/take-over' }));
    });

    it('puts the row back and 504s when the CLI will not die', async () => {
      const { app, db } = makeApp({ endCli: async () => 'still_running' });
      db.update(sessions).set({ endedAt: 7 }).where(eq(sessions.id, 's1')).run();
      const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/take-over' });
      expect(res.statusCode).toBe(504);
      expect(rowOf(db, 's1')).toMatchObject({ source: 'terminal', ended_at: 7 });
    });

    it('puts the row back and 504s when Orbital\'s own process will not stop', async () => {
      const { app, db, runner } = makeApp({ endCli: async () => 'ended' });
      runner.stopAndWait = async () => { throw new Error('timeout'); };
      const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/take-over' });
      expect(res.statusCode).toBe(504);
      expect(rowOf(db, 's1').source).toBe('terminal');
    });

    it('404s for an unknown session', async () => {
      const { app } = makeApp();
      const res = await app.inject({ method: 'POST', url: '/api/sessions/nope/take-over' });
      expect(res.statusCode).toBe(404);
    });
  });

  it('shows an Orbital session a terminal resumed as the terminal\'s', async () => {
    // Spec 2026-10-21-take-over-terminal-session-design § 1: the client locks
    // what the server would refuse.
    const { app, db } = makeApp();
    db.update(sessions).set({ source: 'web' }).where(eq(sessions.id, 's1')).run();
    const session = res200(await app.inject({ method: 'GET', url: '/api/sessions/s1' })).session;
    expect(session.source).toBe('terminal');
    expect(rowOf(db, 's1').source).toBe('web');

    function rowOf(db: any, id: string) {
      return db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
    }
  });

  it('400s on a missing or non-string model rather than clearing the row', async () => {
    const { app, db } = makeApp();
    db.update(sessions).set({ model: 'haiku' }).where(eq(sessions.id, 's2')).run();

    const missing = await app.inject({ method: 'POST', url: '/api/sessions/s2/model', payload: {} });
    expect(missing.statusCode).toBe(400);

    const wrongType = await app.inject({ method: 'POST', url: '/api/sessions/s2/model', payload: { model: 42 } });
    expect(wrongType.statusCode).toBe(400);

    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, 's2')).get() as SessionRow;
    expect(row.model).toBe('haiku');
  });

  it('publishes an upsert after a switch', async () => {
    const { app, hub, runner } = makeApp();
    (runner as any).setModel = async () => {};
    const received = subscribeFake(hub, 'sessions');
    await app.inject({ method: 'POST', url: '/api/sessions/s2/model', payload: { model: 'haiku' } });
    expect(received.at(-1).session).toMatchObject({ id: 's2', model: 'haiku' });
  });

  it('reports each project with the model its newest session used', async () => {
    const { app, db } = makeApp();
    db.update(sessions).set({ model: 'opus[1m]' }).where(eq(sessions.id, 's1')).run();
    db.update(sessions).set({ model: null, resolvedModel: 'claude-haiku-4-5-20251001' }).where(eq(sessions.id, 's2')).run();
    const res = await app.inject({ method: 'GET', url: '/api/projects' });
    expect(res.json().projects).toEqual([
      { cwd: '/w/x', lastModel: 'opus[1m]', last: { provider: 'claude', model: 'opus[1m]', effort: null }, lastUsed: { claude: { model: 'opus[1m]', effort: null, permissionMode: 'acceptEdits' } }, lastAt: 200, lastProgressList: false },
      { cwd: '/w/y', lastModel: 'claude-haiku-4-5-20251001', last: { provider: 'claude', model: 'claude-haiku-4-5-20251001', effort: null }, lastUsed: { claude: { model: 'claude-haiku-4-5-20251001', effort: null, permissionMode: null } }, lastAt: 100, lastProgressList: false },
    ]);
  });

  it('dates each project by its newest session', async () => {
    const { app, db } = makeApp();
    db.insert(sessions).values({
      id: 's3', projectDir: 'p', cwd: '/w/y', title: 'later', lastAt: 300, source: 'terminal',
    }).run();
    const res = await app.inject({ method: 'GET', url: '/api/projects' });
    expect(res.json().projects).toEqual([
      { cwd: '/w/y', lastModel: null, last: { provider: 'claude', model: null, effort: null }, lastUsed: { claude: { model: null, effort: null, permissionMode: null } }, lastAt: 300, lastProgressList: false },
      { cwd: '/w/x', lastModel: null, last: { provider: 'claude', model: null, effort: null }, lastUsed: { claude: { model: null, effort: null, permissionMode: 'acceptEdits' } }, lastAt: 200, lastProgressList: false },
    ]);
  });

  // The phone's project picker has nothing else to search, so it needs every
  // directory a session ran in, not the desktop dialog's short recent list.
  it('lists more than fifty directories', async () => {
    const { app, db } = makeApp();
    db.insert(sessions).values(Array.from({ length: 60 }, (_, i) => ({
      id: `many-${i}`, projectDir: 'p', cwd: `/many/${i}`, title: 't', lastAt: 1000 + i, source: 'terminal' as const,
    }))).run();
    const projects = res200(await app.inject({ method: 'GET', url: '/api/projects' })).projects;
    expect(projects).toHaveLength(62);
    expect(projects[0]).toEqual({ cwd: '/many/59', lastModel: null, last: { provider: 'claude', model: null, effort: null }, lastUsed: { claude: { model: null, effort: null, permissionMode: null } }, lastAt: 1059, lastProgressList: false });
  });

  it('keeps what each provider last ran with in a directory', async () => {
    const { app, db } = makeApp();
    db.insert(sessions).values([
      { id: 'c1', projectDir: '', cwd: '/w/x', title: 't', lastAt: 500, source: 'web', provider: 'codex', model: 'gpt-new', effort: 'high', permissionMode: 'approve-for-me' },
      { id: 'c2', projectDir: '', cwd: '/w/x', title: 't', lastAt: 400, source: 'web', provider: 'codex', model: 'gpt-old', effort: null, permissionMode: 'plan' },
    ]).run();
    const [here] = (await app.inject({ method: 'GET', url: '/api/projects' })).json().projects;
    expect(here).toMatchObject({ cwd: '/w/x', last: { provider: 'codex', model: 'gpt-new', effort: 'high' } });
    expect(here.lastUsed.codex).toEqual({ model: 'gpt-new', effort: 'high', permissionMode: 'approve-for-me' });
    expect(here.lastUsed.claude).toBeDefined();
  });

  it('GET /api/sessions/defaults answers the three new-session settings', async () => {
    const { app, db } = makeApp();
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/defaults' }))).toEqual({
      permissionMode: 'acceptEdits', model: 'sonnet', rememberModelPerProject: true, progressListEnabled: false,
      claudeDirs: [expect.objectContaining({ id: 1, name: 'Personal' })], defaultClaudeDir: 1, lastClaudeDir: null,
      defaultProfiles: { claude: 1 }, lastProfiles: {},
    });
    for (const [key, value] of [
      ['default_permission_mode', 'plan'], ['default_model', ''], ['remember_model_per_project', 'false'],
    ]) {
      db.update(settingsTable).set({ value }).where(eq(settingsTable.key, key)).run();
    }
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/defaults' }))).toEqual({
      permissionMode: 'plan', model: null, rememberModelPerProject: false, progressListEnabled: false,
      claudeDirs: [expect.objectContaining({ id: 1, name: 'Personal' })], defaultClaudeDir: 1, lastClaudeDir: null,
      defaultProfiles: { claude: 1 }, lastProfiles: {},
    });
  });

  it('GET /api/sessions/defaults falls back when the settings table was emptied', async () => {
    const { app, db } = makeApp();
    db.delete(settingsTable).run();
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/defaults' }))).toEqual({
      permissionMode: 'acceptEdits', model: null, rememberModelPerProject: true, progressListEnabled: false,
      claudeDirs: [expect.objectContaining({ id: 1, name: 'Personal' })], defaultClaudeDir: 1, lastClaudeDir: null,
      defaultProfiles: { claude: 1 }, lastProfiles: {},
    });
  });
});

// ---------------------------------------------------------------------------
// Claude directories (spec 2026-10-04-multiple-claude-directories-design)
// ---------------------------------------------------------------------------

describe('Claude directories', () => {
  const launchBody = { cwd: '/p', prompt: 'go', permissionMode: 'acceptEdits' };

  /** Adds a directory through the route and answers its id. */
  async function addDir(app: FastifyInstance, name: string, path: string): Promise<number> {
    const res = await app.inject({ method: 'POST', url: '/api/claude-dirs', payload: { name, path } });
    expect(res.statusCode).toBe(201);
    return res.json().claudeDir.id;
  }

  it('lists the directories with their default, presence and account', async () => {
    const { app, claudeDir } = makeApp();
    const work = makeTmpDir('work');
    writeFileSync(join(work, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@work.example' } }));
    const id = await addDir(app, 'Work', work);
    expect(res200(await app.inject({ method: 'GET', url: '/api/claude-dirs' })).claudeDirs).toEqual([
      expect.objectContaining({ id: 1, name: 'Personal', path: claudeDir, isDefault: true, exists: true, overriddenByEnv: true }),
      { id, name: 'Work', path: work, isDefault: false, exists: true, overriddenByEnv: false, provider: 'claude', account: 'me@work.example' },
    ]);
  });

  it('gives the phone each directory`s path, account and presence through /api/sessions/defaults', async () => {
    const { app } = makeApp();
    const work = makeTmpDir('work');
    writeFileSync(join(work, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@work.example' } }));
    const id = await addDir(app, 'Work', work);
    const read = async () => res200(await app.inject({ method: 'GET', url: '/api/sessions/defaults' })).claudeDirs[1];
    expect(await read()).toEqual({ id, name: 'Work', provider: 'claude', path: work, account: 'me@work.example', exists: true });
    rmSync(work, { recursive: true, force: true });
    expect(await read()).toEqual({ id, name: 'Work', provider: 'claude', path: work, account: null, exists: false });
  });

  it('refuses an unknown claudeDirId and starts nothing', async () => {
    const { app, startCalls } = makeApp();
    const res = await app.inject({ method: 'POST', url: '/api/sessions', payload: { ...launchBody, claudeDirId: 99 } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'unknown_claude_dir' });
    expect(startCalls).toEqual([]);
  });

  it('launches under the chosen directory, shapes the session with it, and remembers the choice', async () => {
    const { app, startCalls } = makeApp();
    const work = await addDir(app, 'Work', makeTmpDir('work'));
    const res = await app.inject({ method: 'POST', url: '/api/sessions', payload: { ...launchBody, claudeDirId: work } });
    expect(res.statusCode).toBe(201);
    expect(startCalls[0]).toMatchObject({ claudeDirId: work });
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/web-9' })).session.claudeDirId).toBe(work);
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/defaults' }))).toMatchObject({
      claudeDirs: [{ id: 1, name: 'Personal' }, { id: work, name: 'Work' }], defaultClaudeDir: 1, lastClaudeDir: work,
    });
  });

  it('runs a launch without a choice under default_claude_dir, which must name a directory', async () => {
    const { app, startCalls } = makeApp();
    const work = await addDir(app, 'Work', makeTmpDir('work'));
    const bad = await app.inject({ method: 'PATCH', url: '/api/settings', payload: { default_claude_dir: '99' } });
    expect(bad.statusCode).toBe(400);
    res200(await app.inject({ method: 'PATCH', url: '/api/settings', payload: { default_claude_dir: String(work) } }));
    await app.inject({ method: 'POST', url: '/api/sessions', payload: launchBody });
    expect(startCalls[0]).toMatchObject({ claudeDirId: work });
  });

  it('refuses a path already configured, however it is spelled', async () => {
    const { app, claudeDir } = makeApp();
    const root = makeTmpDir('dup');
    const real = join(root, 'real');
    mkdirSync(real);
    symlinkSync(real, join(root, 'link'));
    await addDir(app, 'Work', real);
    for (const path of [real, `${real}/`, join(root, 'link'), claudeDir]) {
      const res = await app.inject({ method: 'POST', url: '/api/claude-dirs', payload: { name: 'Again', path } });
      expect(res.statusCode, path).toBe(400);
      expect(res.json()).toEqual({ error: 'duplicate' });
    }
  });

  it('never removes the last directory, and hides a removed one\'s sessions', async () => {
    const { app, db } = makeApp();
    expect((await app.inject({ method: 'DELETE', url: '/api/claude-dirs/1' })).statusCode).toBe(409);
    const work = await addDir(app, 'Work', makeTmpDir('work'));
    db.insert(sessions).values({ id: 'w1', projectDir: 'p', cwd: '/w', lastAt: 300, claudeDirId: work }).run();
    const listed = async () =>
      res200(await app.inject({ method: 'GET', url: '/api/sessions' })).sessions.map((s: { id: string }) => s.id);
    expect(await listed()).toContain('w1');
    expect((await app.inject({ method: 'DELETE', url: `/api/claude-dirs/${work}` })).statusCode).toBe(204);
    expect(await listed()).not.toContain('w1');
    // The row stays, for the directory to bring back.
    expect(db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, 'w1')).get()).toBeDefined();
    expect((await app.inject({ method: 'DELETE', url: '/api/claude-dirs/1' })).statusCode).toBe(409);
  });

  it('reads the model catalog of ?claudeDir, and refuses an unknown one', async () => {
    const { app } = makeApp();
    expect(res200(await app.inject({ method: 'GET', url: '/api/models?claudeDir=1' })).models).toHaveLength(1);
    const res = await app.inject({ method: 'GET', url: '/api/models?claudeDir=99' });
    expect(res.statusCode).toBe(400);
  });
});

describe('.mcp.json approval', () => {
  /** A project whose `.mcp.json` names `alpha` and `beta`, neither decided. */
  function project() {
    const cwd = makeTmpDir('mcpjson-route');
    writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({
      mcpServers: { alpha: { command: 'node', args: ['a.js'] }, beta: { type: 'http', url: 'https://b.example' } },
    }));
    return cwd;
  }
  const localSettings = (cwd: string) => JSON.parse(readFileSync(join(cwd, '.claude', 'settings.local.json'), 'utf8'));

  it('answers the undecided servers of a cwd, read against the chosen directory', async () => {
    const { app, claudeDir } = makeApp();
    const cwd = project();
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ enabledMcpjsonServers: ['beta'] }));
    const url = `/api/mcpjson?cwd=${encodeURIComponent(cwd)}&claudeDirId=1`;
    expect(res200(await app.inject({ method: 'GET', url }))).toEqual({
      undecided: [{ name: 'alpha', command: 'node', args: ['a.js'], source: 'file', file: 'a.js' }],
    });
  });

  it('has nothing to ask under a directory that is not Claude\'s', async () => {
    const { app, db } = makeApp();
    const cwd = project();
    db.insert(claudeDirsTable).values({ id: 7, name: 'work', path: makeTmpDir('other-dir'), createdAt: 1, provider: 'codex' }).run();
    const url = `/api/mcpjson?cwd=${encodeURIComponent(cwd)}&claudeDirId=7`;
    expect(res200(await app.inject({ method: 'GET', url }))).toEqual({ undecided: [] });
  });

  it('expands ~ in the cwd, and refuses a missing or relative one and an unknown directory', async () => {
    const { app } = makeApp();
    const cwd = makeHomeDir('mcpjson-route');
    writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { alpha: { command: 'x' } } }));
    const tilde = `~/${basename(cwd)}`;
    expect(res200(await app.inject({ method: 'GET', url: `/api/mcpjson?cwd=${encodeURIComponent(tilde)}` })).undecided)
      .toEqual([{ name: 'alpha', command: 'x', args: [], source: 'program' }]);
    for (const [url, error] of [
      ['/api/mcpjson', 'cwd_required'],
      ['/api/mcpjson?cwd=relative/dir', 'cwd_required'],
      [`/api/mcpjson?cwd=${encodeURIComponent(cwd)}&claudeDirId=99`, 'unknown_claude_dir'],
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(400);
      expect(res.json(), url).toEqual({ error });
    }
  });

  it('records the answers before the launch, where the CLI keeps them', async () => {
    const { app, startCalls } = makeApp();
    const cwd = project();
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd, prompt: 'go', permissionMode: 'acceptEdits', mcpjson: { allow: ['alpha'], deny: ['beta'] } },
    });
    expect(res.statusCode).toBe(201);
    expect(localSettings(cwd)).toEqual({ enabledMcpjsonServers: ['alpha'], disabledMcpjsonServers: ['beta'] });
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0]).not.toHaveProperty('mcpjson');
    expect(res200(await app.inject({ method: 'GET', url: `/api/mcpjson?cwd=${encodeURIComponent(cwd)}` })).undecided)
      .toEqual([]);
  });

  it('asks again about a server allowed through Orbital once its command changes', async () => {
    const { app } = makeApp();
    const cwd = project();
    const get = async () =>
      res200(await app.inject({ method: 'GET', url: `/api/mcpjson?cwd=${encodeURIComponent(cwd)}` })).undecided
        .map((s: { name: string }) => s.name);
    await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd, prompt: 'go', permissionMode: 'acceptEdits', mcpjson: { allow: ['alpha', 'beta'], deny: [] } },
    });
    expect(await get()).toEqual([]);
    writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({
      mcpServers: { alpha: { command: 'node', args: ['other.js'] }, beta: { type: 'http', url: 'https://b.example' } },
    }));
    expect(await get()).toEqual(['alpha']);
  });

  it('reads the one project file a server runs, and nothing else', async () => {
    const { app } = makeApp();
    const cwd = project();
    writeFileSync(join(cwd, 'a.js'), 'console.log(1)\n');
    const get = (query: string) => app.inject({ method: 'GET', url: `/api/mcpjson/file?${query}` });
    const ok = await get(`cwd=${encodeURIComponent(cwd)}&server=alpha`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ content: 'console.log(1)\n', lines: 2 });
    // `beta` is a URL, and `gamma` is not in `.mcp.json`: neither names a file.
    for (const server of ['beta', 'gamma']) {
      expect((await get(`cwd=${encodeURIComponent(cwd)}&server=${server}`)).statusCode, server).toBe(404);
    }
    expect((await get(`cwd=${encodeURIComponent(cwd)}`)).statusCode).toBe(400);
    expect((await get('cwd=relative&server=alpha')).statusCode).toBe(400);
  });

  it('refuses a server file that leaves the project through a symlink', async () => {
    const { app } = makeApp();
    const cwd = project();
    const outside = makeTmpDir('mcpjson-outside');
    writeFileSync(join(outside, 'secret.js'), 'x');
    symlinkSync(join(outside, 'secret.js'), join(cwd, 'a.js'));
    const res = await app.inject({ method: 'GET', url: `/api/mcpjson/file?cwd=${encodeURIComponent(cwd)}&server=alpha` });
    expect(res.statusCode).toBe(403);
  });

  it('launches without answers and writes nothing — the runner keeps undecided servers out', async () => {
    const { app, startCalls } = makeApp();
    const cwd = project();
    const res = await app.inject({ method: 'POST', url: '/api/sessions', payload: { cwd, prompt: 'go', permissionMode: 'acceptEdits' } });
    expect(res.statusCode).toBe(201);
    expect(startCalls).toHaveLength(1);
    expect(() => readFileSync(join(cwd, '.claude', 'settings.local.json'))).toThrow();
  });

  it('refuses malformed answers and starts nothing', async () => {
    const { app, startCalls } = makeApp();
    const cwd = project();
    for (const mcpjson of [
      [], 'alpha', { allow: ['alpha'] }, { allow: 'alpha', deny: [] }, { allow: [''], deny: [] },
      { allow: [1], deny: [] }, { allow: ['alpha'], deny: ['alpha'] },
    ]) {
      const res = await app.inject({
        method: 'POST', url: '/api/sessions', payload: { cwd, prompt: 'go', permissionMode: 'acceptEdits', mcpjson },
      });
      expect(res.statusCode, JSON.stringify(mcpjson)).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_mcpjson' });
    }
    expect(startCalls).toEqual([]);
    expect(() => readFileSync(join(cwd, '.claude', 'settings.local.json'))).toThrow();
  });
});

describe('a launch with a progress list', () => {
  const launch = (app: FastifyInstance, extra: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/sessions', payload: { cwd: '/w/p', prompt: 'go', permissionMode: 'acceptEdits', ...extra } });
  const enable = (db: OrbitalDb) => db.insert(settingsTable).values({ key: 'progress_list_enabled', value: 'true' }).run();

  it('is refused while Labs is off, and starts nothing', async () => {
    const { app, startCalls } = makeApp();
    const res = await launch(app, { progressList: true });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'progress_list_disabled' });
    expect(startCalls).toEqual([]);
  });

  it('starts the session with one and records it on the row, and remembers it for the directory', async () => {
    const { app, db, startCalls } = makeApp();
    enable(db);
    expect((await launch(app, { progressList: true })).statusCode).toBe(201);
    expect(startCalls[0].progressList).toBe(true);
    const row = db.select({ progressList: sessions.progressList }).from(sessions).where(eq(sessions.id, 'web-9')).get();
    expect(row?.progressList).toBe(true);
    const projects = res200(await app.inject({ method: 'GET', url: '/api/projects' })).projects;
    expect(projects.find((p: { cwd: string }) => p.cwd === '/w/p').lastProgressList).toBe(true);
    // A terminal session has no choice to remember.
    expect(projects.find((p: { cwd: string }) => p.cwd === '/w/x').lastProgressList).toBe(false);
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/defaults' })).progressListEnabled).toBe(true);
  });

  it('remembers only what the dialog chose: a session started another way resets nothing', async () => {
    const { app, db } = makeApp();
    enable(db);
    expect((await launch(app, { cwd: '/w/q', progressList: true })).statusCode).toBe(201);
    expect(db.select({ choice: sessions.progressListChoice }).from(sessions).where(eq(sessions.id, 'web-9')).get()?.choice).toBe(true);
    // Newer, without the dialog's choice: a spawn_session child, a Clear.
    db.insert(sessions).values({
      id: 'spawned', projectDir: 'p', cwd: '/w/q', source: 'web', spawnedBy: 'web-9', lastAt: Date.now() + 1_000,
    }).run();
    const lastHere = async () => (res200(await app.inject({ method: 'GET', url: '/api/projects' })).projects as
      { cwd: string; lastProgressList: boolean }[]).find((p) => p.cwd === '/w/q')?.lastProgressList;
    expect(await lastHere()).toBe(true);
    // The dialog's own "off" is a choice, and counts.
    db.update(sessions).set({ progressListChoice: false, lastAt: Date.now() + 2_000 }).where(eq(sessions.id, 'spawned')).run();
    expect(await lastHere()).toBe(false);
  });

  it('starts without one when the flag is false or absent', async () => {
    const { app, db, startCalls } = makeApp();
    expect((await launch(app, { progressList: false })).statusCode).toBe(201);
    expect((await launch(app, {})).statusCode).toBe(201);
    expect(startCalls.map((c) => c.progressList)).toEqual([false, false]);
    expect(db.select({ progressList: sessions.progressList }).from(sessions).where(eq(sessions.id, 'web-9')).get()?.progressList)
      .toBe(false);
  });

  it('refuses a flag that is not a boolean, and one on a resume', async () => {
    const { app, db, startCalls } = makeApp();
    enable(db);
    for (const extra of [{ progressList: 'yes' }, { progressList: 1 }, { progressList: true, resume: 's1' }]) {
      const res = await launch(app, extra);
      expect(res.statusCode, JSON.stringify(extra)).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_progress_list' });
    }
    expect(startCalls).toEqual([]);
  });

  it('gives a resume what its row was started with', async () => {
    const { app, db, startCalls } = makeApp();
    db.update(sessions).set({ progressList: true }).where(eq(sessions.id, 's2')).run();
    expect((await launch(app, { resume: 's2' })).statusCode).toBe(201);
    expect(startCalls[0]).toMatchObject({ resume: 's2', progressList: true });
  });
});

describe('buildServer smoke', () => {
  it('boots, serves /api/sessions and /ws upgrade route exists', async () => {
    const dir = makeTmpDir('boot');
    const app = await buildServer({
      dbPath: join(dir, 'index.db'),
      claudeDir: dir, // empty: no projects/, no sessions/ — must still boot
    });
    const res = await app.inject({ method: 'GET', url: '/api/sessions' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessions: [] });
    await app.close();
  });
});

// ---------------------------------------------------------------------------
// POST /api/sessions with an id the browser minted (it subscribes first)
// ---------------------------------------------------------------------------

describe('POST /api/sessions with a browser-minted session id', () => {
  const CLIENT_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  const SERVER_MINTED = '8c2a1f6e-7b3d-4c5a-9e1f-2a3b4c5d6e7f';

  /** SDK fake that parks on stdin: the session stays alive and says nothing. */
  const idleSdk = ({ prompt }: any) => {
    async function* gen(): AsyncGenerator<any> {
      for await (const _msg of prompt) { /* take the turn, answer nothing */ }
    }
    return gen() as any;
  };

  // A real Runner, not the fake at the top of this file: the point of the
  // 400 case is that no CLI was spawned, and a fake whose `active()` is a
  // hardcoded `[]` could never show that.
  /** `seed` writes rows before the routes load what is stored. */
  function makeLaunchApp(
    seed?: (db: OrbitalDb) => void, spawnOnMember?: RouteContext['spawnOnMember'], drivers?: ProviderDriver[], crew?: Partial<CrewService>,
  ) {
    const db = openTmpDb('mint');
    seed?.(db);
    const hub = new Hub();
    const claudeDirs = testClaudeDirs(db, { get: () => '', set: () => {} }, '/nonexistent', { list: async () => [] });
    /** The env each spawned CLI was given, in order. */
    const envs: unknown[] = [];
    const runner = new Runner({
      hub, newSessionId: () => SERVER_MINTED,
      queryFn: ((args: any) => {
        envs.push(args.options.env);
        return idleSdk(args);
      }) as any,
      envFor: (id) => claudeDirs.envFor(id),
      drivers,
    });
    const app = Fastify();
    registerRoutes(app, {
      harness: stubHarness(db),
      db,
      registry: { get: () => undefined, all: () => [], rescan: () => {}, drop: () => {} },
      runner,
      hub,
      claudeDirs,
      transcriptPath: (id, projectDir) => join('/nonexistent', projectDir, `${id}.jsonl`),
      subagents: new SubagentStore(),
      backgroundTasks: new BackgroundTaskStore(),
      terminals: new TerminalStore({ shell: { file: '/bin/sh', args: [] } }),
      recentTools: new RecentToolsStore(),
      git: gitStore,
      ide: ideStore,
      branchStatus: branchStatusStore,
      subagentTranscripts: new SubagentTranscripts(),
      errors: new ErrorLog({ db, hub }),
      titler: stubTitler(),
      narrator: new Narrator({ db, queryFn: noNarrateQuery, model: () => '' }),
      images: { put: () => null, putBytes: () => null, read: () => null, entry: () => null, bytes: () => null }, imagesDir: '/nonexistent',
      files: { putBytes: () => null },
      remote: stubRemote(db, hub, { put: () => null, putBytes: () => null, read: () => null, entry: () => null, bytes: () => null }, '/nonexistent', { get: () => '' }),
      settings: { get: (key) => db.select().from(settingsTable).where(eq(settingsTable.key, key)).get()?.value ?? '', set: () => {} },
      mcpFor: () => noMcp,
      retention: retentionFor(db),
      ...(spawnOnMember ? { spawnOnMember } : {}),
      ...(crew ? { crew: crew as CrewService } : {}),
    });
    return { app, db, runner, hub, claudeDirs, envs, close: () => { runner.dispose(); db.$client.close(); } };
  }

  const launch = (app: FastifyInstance, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/p', prompt: 'go', permissionMode: 'acceptEdits', ...payload },
    });

  it('creates the session under exactly the id the browser sent', async () => {
    const { app, db, runner, close } = makeLaunchApp();
    const res = await launch(app, { sessionId: CLIENT_ID });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ sessionId: CLIENT_ID });
    // The row, the runner and the topic the browser is already sitting on
    // all name the same session — which is the entire point.
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, CLIENT_ID)).get() as SessionRow;
    expect(row).toBeDefined();
    expect(row.source).toBe('web');
    expect(runner.status(CLIENT_ID)).toBeDefined();
    expect(runner.active()).toEqual([CLIENT_ID]);
    close();
  });

  // Not a UUID at all, a v1 UUID (the CLI takes no other shape than v4), and
  // an empty string — which is *present* and wrong, not absent.
  for (const [label, sessionId] of [
    ['not a UUID', 'my-favourite-session'],
    ['a v1 UUID', '2c1e4f7a-9c1b-11ee-b9d1-0242ac120002'],
    ['an empty string', ''],
  ] as const) {
    it(`400s on ${label} and starts nothing`, async () => {
      const { app, db, runner, close } = makeLaunchApp();
      const res = await launch(app, { sessionId });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'sessionId must be a v4 UUID' });
      // The worst outcome here would be a 400 that still spawned a CLI: a
      // running session nothing in the UI can ever name.
      expect(runner.active()).toEqual([]);
      expect(db.select(sessionColumns).from(sessions).all()).toEqual([]);
      close();
    });
  }

  it('409s when a row already holds that id', async () => {
    const { app, db, runner, close } = makeLaunchApp();
    db.insert(sessions)
      .values({ id: CLIENT_ID, projectDir: 'p', cwd: '/w/x', lastAt: 1, source: 'terminal' })
      .run();
    const res = await launch(app, { sessionId: CLIENT_ID });
    expect(res.statusCode).toBe(409);
    expect(runner.active()).toEqual([]);
    close();
  });

  it('409s when the runner is already running that id', async () => {
    const { app, runner, close } = makeLaunchApp();
    // Live in the runner but with no row of its own — the sessions table
    // alone would have said this id was free.
    await runner.start({ cwd: '/p', prompt: 'go', permissionMode: 'plan', sessionId: CLIENT_ID });
    const res = await launch(app, { sessionId: CLIENT_ID });
    expect(res.statusCode).toBe(409);
    expect(runner.active()).toEqual([CLIENT_ID]);
    close();
  });

  it('409s when the runner ran that id and has since stopped it', async () => {
    const { app, runner, close } = makeLaunchApp();
    // A stopped session no longer has a `status()` — the transcript under
    // its name is still on disk, though, and no row says so here.
    await runner.start({ cwd: '/p', prompt: 'go', permissionMode: 'plan', sessionId: CLIENT_ID });
    await runner.stop(CLIENT_ID);
    expect(runner.status(CLIENT_ID)).toBeUndefined();
    const res = await launch(app, { sessionId: CLIENT_ID });
    expect(res.statusCode).toBe(409);
    expect(runner.active()).toEqual([]);
    close();
  });

  it('mints server-side when the body carries no sessionId at all', async () => {
    const { app, db, runner, close } = makeLaunchApp();
    const res = await launch(app, {});
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ sessionId: SERVER_MINTED });
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, SERVER_MINTED)).get() as SessionRow;
    expect(row).toBeDefined();
    expect(runner.active()).toEqual([SERVER_MINTED]);
    close();
  });

  describe('spawn_session', () => {
    const rowOf = (db: OrbitalDb, id: string) =>
      db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;

    async function withParent(model?: string) {
      const launched = makeLaunchApp();
      const cwd = makeTmpDir('spawn');
      await launch(launched.app, { sessionId: CLIENT_ID, cwd, ...(model ? { model } : {}) });
      return { ...launched, cwd };
    }

    it('starts a session in the parent\'s cwd, mode and model, marked with the parent', async () => {
      const { db, runner, cwd, close } = await withParent('opus');
      // The mode as it stands now, not as the parent was launched.
      await runner.setPermissionMode(CLIENT_ID, 'bypassPermissions');
      const result = await runner.spawner!(CLIENT_ID, { prompt: 'do the other thing' });
      expect(result).toEqual({ sessionId: SERVER_MINTED, cwd });
      expect(rowOf(db, SERVER_MINTED)).toMatchObject({
        cwd, source: 'web', permission_mode: 'bypassPermissions', model: 'opus', spawned_by: CLIENT_ID,
      });
      expect(rowOf(db, CLIENT_ID)?.spawned_by).toBeNull();
      close();
    });

    it('puts both in one group while groups are on, and leaves them apart otherwise', async () => {
      const off = await withParent();
      await off.runner.spawner!(CLIENT_ID, { prompt: 'go' });
      expect(rowOf(off.db, SERVER_MINTED)?.galaxy_id).toBeNull();
      off.close();
      const { db, runner, close } = await withParent();
      db.insert(settingsTable).values({ key: 'galaxies_enabled', value: 'true' }).run();
      await runner.spawner!(CLIENT_ID, { prompt: 'go' });
      expect(rowOf(db, SERVER_MINTED)?.galaxy_id).toBeTruthy();
      expect(rowOf(db, CLIENT_ID)?.galaxy_id).toBe(rowOf(db, SERVER_MINTED)?.galaxy_id);
      close();
    });

    // Spec 2026-12-29-more-than-one-ai-provider-design § 2c.
    it('starts the child on the parent\'s provider', async () => {
      const acme = fakeDriver('acme');
      const { db, runner, envs, close } = makeLaunchApp(undefined, undefined, [acme]);
      db.insert(sessions).values({ id: CLIENT_ID, projectDir: 'p', cwd: makeTmpDir('spawn'), lastAt: 1, source: 'web', provider: 'acme' }).run();
      await runner.start({ cwd: '/p', prompt: 'go', permissionMode: 'plan', sessionId: CLIENT_ID, provider: 'acme' });
      await runner.spawner!(CLIENT_ID, { prompt: 'go' });
      expect(acme.starts).toMatchObject([{ sessionId: CLIENT_ID }, { sessionId: SERVER_MINTED }]);
      expect(rowOf(db, SERVER_MINTED)?.provider).toBe('acme');
      expect(envs).toEqual([]);
      close();
    });

    it('puts the child under the parent\'s hand-picked tag', async () => {
      const { db, runner, close } = await withParent();
      db.insert(tags).values({ id: 42, name: 'work', hue: 10 }).run();
      db.insert(sessionTags).values({ sessionId: CLIENT_ID, tagId: 42, origin: 'manual' }).run();
      await runner.spawner!(CLIENT_ID, { prompt: 'go' });
      const childTags = db.select({ tagId: sessionTags.tagId, origin: sessionTags.origin })
        .from(sessionTags).where(eq(sessionTags.sessionId, SERVER_MINTED)).all();
      expect(childTags).toEqual([{ tagId: 42, origin: 'manual' }]);
      close();
    });

    it('lets the tool pick another model', async () => {
      const { db, runner, close } = await withParent('opus');
      await runner.spawner!(CLIENT_ID, { prompt: 'go', model: 'haiku' });
      expect(rowOf(db, SERVER_MINTED)?.model).toBe('haiku');
      close();
    });

    it('refuses a cwd that is not a directory, and starts nothing', async () => {
      const { db, runner, cwd, close } = await withParent();
      await expect(runner.spawner!(CLIENT_ID, { prompt: 'go', cwd: join(cwd, 'missing') }))
        .rejects.toThrow(/no such directory/);
      await expect(runner.spawner!(CLIENT_ID, { prompt: 'go', cwd: 'relative/dir' }))
        .rejects.toThrow(/absolute/);
      expect(rowOf(db, SERVER_MINTED)).toBeUndefined();
      expect(runner.active()).toEqual([CLIENT_ID]);
      close();
    });

    it('runs the child under the parent\'s Claude directory', async () => {
      const launched = makeLaunchApp();
      const workPath = makeTmpDir('work');
      const work = launched.claudeDirs.add({ name: 'Work', path: workPath });
      if (!work.ok) throw new Error('not added');
      await launch(launched.app, { sessionId: CLIENT_ID, cwd: makeTmpDir('spawn'), claudeDirId: work.dir.id });
      await launched.runner.spawner!(CLIENT_ID, { prompt: 'go' });
      expect(rowOf(launched.db, SERVER_MINTED)?.claude_dir_id).toBe(work.dir.id);
      // Both CLIs got the work directory, and nothing inherited.
      expect(launched.envs).toEqual([
        expect.objectContaining({ CLAUDE_CONFIG_DIR: workPath }),
        expect.objectContaining({ CLAUDE_CONFIG_DIR: workPath }),
      ]);
      launched.close();
    });

    it('refuses a parent that is not running', async () => {
      const { runner, close } = await withParent();
      await expect(runner.spawner!('not-running', { prompt: 'go' })).rejects.toThrow(/no longer running/);
      close();
    });

    const childTagsOf = (db: OrbitalDb) => db.select({ tagId: sessionTags.tagId, origin: sessionTags.origin })
      .from(sessionTags).where(eq(sessionTags.sessionId, SERVER_MINTED)).orderBy(sessionTags.tagId).all();

    it('puts the child under the tags named, in place of the parent\'s', async () => {
      const { db, runner, close } = await withParent();
      db.insert(tags).values([{ id: 42, name: 'work', hue: 10 }, { id: 43, name: 'deep work', hue: 20 }, { id: 44, name: 'home', hue: 30 }]).run();
      db.insert(sessionTags).values({ sessionId: CLIENT_ID, tagId: 42, origin: 'manual' }).run();
      await runner.spawner!(CLIENT_ID, { prompt: 'go', tags: ['deep work', 'home'] });
      expect(childTagsOf(db)).toEqual([{ tagId: 43, origin: 'manual' }, { tagId: 44, origin: 'manual' }]);
      close();
    });

    it('refuses a tag name no tag has, naming it, and starts and creates nothing', async () => {
      const { db, runner, close } = await withParent();
      db.insert(tags).values({ id: 42, name: 'work', hue: 10 }).run();
      const before = db.select().from(tags).all();
      await expect(runner.spawner!(CLIENT_ID, { prompt: 'go', tags: ['work', 'Work'] })).rejects.toThrow(/"Work"/);
      expect(rowOf(db, SERVER_MINTED)).toBeUndefined();
      expect(db.select().from(tags).all()).toEqual(before);
      close();
    });

    it('runs the child under the profile named, and refuses one this device does not have', async () => {
      const launched = makeLaunchApp();
      const work = launched.claudeDirs.add({ name: 'Work', path: makeTmpDir('work') });
      if (!work.ok) throw new Error('not added');
      await launch(launched.app, { sessionId: CLIENT_ID, cwd: makeTmpDir('spawn') });
      await expect(launched.runner.spawner!(CLIENT_ID, { prompt: 'go', profile: 'Play' })).rejects.toThrow(/"Play"/);
      expect(rowOf(launched.db, SERVER_MINTED)).toBeUndefined();
      await launched.runner.spawner!(CLIENT_ID, { prompt: 'go', profile: 'Work' });
      expect(rowOf(launched.db, SERVER_MINTED)?.claude_dir_id).toBe(work.dir.id);
      launched.close();
    });

    describe('on another device', () => {
      const MEMBER = 'member-1';
      async function withMember(answer: unknown) {
        const sent: Record<string, unknown>[] = [];
        const launched = makeLaunchApp(undefined, async (_machine, body) => {
          sent.push(body);
          return { status: 201, body: answer };
        });
        await launch(launched.app, { sessionId: CLIENT_ID, cwd: makeTmpDir('spawn') });
        return { ...launched, sent };
      }

      it('sends the names along and says nothing more when the member applied them', async () => {
        const { runner, sent, close } = await withMember({
          sessionId: 'there-1', applied: { tags: ['work'], profile: 'Work', profileFallback: false },
        });
        const result = await runner.spawner!(CLIENT_ID, { prompt: 'go', cwd: '/there', machine: MEMBER, tags: ['work'], profile: 'Work' });
        expect(sent[0]).toMatchObject({ tags: ['work'], profile: 'Work' });
        expect(result).toEqual({ sessionId: 'there-1', cwd: '/there' });
        close();
      });

      it('notes the member\'s default profile used in place of one it does not have', async () => {
        const { runner, close } = await withMember({
          sessionId: 'there-1', applied: { tags: [], profile: 'Personal', profileFallback: true },
        });
        const result = await runner.spawner!(CLIENT_ID, { prompt: 'go', cwd: '/there', machine: MEMBER, profile: 'Work' });
        expect(result.note).toMatch(/default profile/);
        close();
      });

      it('notes an older member that did not confirm, only when something was asked', async () => {
        const { runner, sent, close } = await withMember({ sessionId: 'there-1' });
        const asked = await runner.spawner!(CLIENT_ID, { prompt: 'go', cwd: '/there', machine: MEMBER, tags: ['work'] });
        expect(asked.note).toMatch(/older version/);
        const plain = await runner.spawner!(CLIENT_ID, { prompt: 'go', cwd: '/there', machine: MEMBER });
        expect(plain.note).toBeUndefined();
        expect(sent[1]).not.toHaveProperty('tags');
        expect(sent[1]).not.toHaveProperty('profile');
        close();
      });
    });

    describe('received from another device', () => {
      it('resolves the names, falls back to the default profile, and says what it applied', async () => {
        const { app, db, claudeDirs, close } = makeLaunchApp();
        db.insert(tags).values({ id: 42, name: 'work', hue: 10 }).run();
        const res = await launch(app, { cwd: makeTmpDir('member'), tags: ['work'], profile: 'Nope' });
        expect(res.statusCode).toBe(201);
        const defaultName = claudeDirs.get(claudeDirs.defaultId())!.name;
        expect(res.json().applied).toEqual({ tags: ['work'], profile: defaultName, profileFallback: true });
        expect(childTagsOf(db)).toEqual([{ tagId: 42, origin: 'manual' }]);
        close();
      });

      it('refuses an unknown tag, naming it, and answers no `applied` when nothing was asked', async () => {
        const { app, runner, close } = makeLaunchApp();
        const refused = await launch(app, { cwd: makeTmpDir('member'), tags: ['nope'] });
        expect(refused.statusCode).toBe(400);
        expect(refused.json()).toEqual({ error: 'unknown_tag', tag: 'nope' });
        expect(runner.active()).toEqual([]);
        const plain = await launch(app, { cwd: makeTmpDir('member') });
        expect(plain.json()).not.toHaveProperty('applied');
        close();
      });
    });
  });

  describe('list_sessions and archive_session', () => {
    const IDLE = 'idle-1';
    const ENDED = 'ended-1';

    /** A worktree launch whose worktree could not be made. */
    const NOT_STARTED = 'not-started-1';

    /** The caller running, a session it spawned working, one asleep, one archived, and one not started. */
    async function withSessions(crew?: Partial<CrewService>) {
      const launched = makeLaunchApp((db) => {
        db.insert(sessions).values({ id: NOT_STARTED, projectDir: '', cwd: '/repo', source: 'web', claudeDirId: 1, lastAt: 500 }).run();
        db.insert(sessionSetups).values({
          sessionId: NOT_STARTED, phase: 'failed', step: 2, repoRoot: '/repo', made: 'none',
          launch: { cwd: '/repo', base: 'origin/main', permissionMode: 'default' }, prompt: 'go', startedAt: 0,
        }).run();
      }, undefined, undefined, crew);
      const cwd = makeTmpDir('keeper');
      await launch(launched.app, { sessionId: CLIENT_ID, cwd });
      await launched.runner.spawner!(CLIENT_ID, { prompt: 'go' });
      const claudeDirId = launched.claudeDirs.defaultId();
      launched.db.insert(sessions).values([
        { id: IDLE, projectDir: '', cwd: join(cwd, 'sub'), source: 'web', claudeDirId, lastAt: 2000 },
        { id: ENDED, projectDir: '', cwd: '/elsewhere', source: 'web', claudeDirId, lastAt: 1000, endedAt: 1500 },
      ]).run();
      return { ...launched, cwd, keeper: launched.runner.sessionKeeper! };
    }

    const endedAt = (db: OrbitalDb, id: string) =>
      db.select({ at: sessions.endedAt }).from(sessions).where(eq(sessions.id, id)).get()?.at;

    it('lists sessions without the archived ones, the caller marked', async () => {
      const { keeper, close } = await withSessions();
      const listed = keeper.list(CLIENT_ID, {});
      expect(listed.map((s) => s.id).sort()).toEqual([CLIENT_ID, IDLE, NOT_STARTED, SERVER_MINTED].sort());
      // Idle on the wire, and said to be not started: archiving it would not be tidying up.
      expect(listed.find((s) => s.id === NOT_STARTED)).toMatchObject({ status: 'idle', setup: 'not_started' });
      expect(listed.find((s) => s.id === IDLE)).not.toHaveProperty('setup');
      expect(listed.find((s) => s.id === CLIENT_ID)).toMatchObject({ self: true, alive: true });
      expect(listed.find((s) => s.id === IDLE)).toMatchObject({
        self: false, alive: false, status: 'idle', lastAt: new Date(2000).toISOString(), archivedAt: null,
      });
      expect(keeper.list(CLIENT_ID, { includeArchived: true }).find((s) => s.id === ENDED))
        .toMatchObject({ status: 'ended', archivedAt: new Date(1500).toISOString() });
      close();
    });

    it('filters by a directory and everything below it, not by a shared prefix', async () => {
      const { keeper, cwd, close } = await withSessions();
      expect(keeper.list(CLIENT_ID, { cwd: join(cwd, 'sub') }).map((s) => s.id)).toEqual([IDLE]);
      expect(keeper.list(CLIENT_ID, { cwd: `${cwd}/` })).toHaveLength(3);
      expect(keeper.list(CLIENT_ID, { cwd: '/repo' }).map((s) => s.id)).toEqual([NOT_STARTED]);
      expect(keeper.list(CLIENT_ID, { cwd: `${cwd}-other` })).toEqual([]);
      expect(() => keeper.list(CLIENT_ID, { cwd: 'relative' })).toThrow(/absolute/);
      close();
    });

    it('archives an idle session the way End does, and a second time does nothing', async () => {
      const { keeper, db, close } = await withSessions();
      expect(await keeper.archive(CLIENT_ID, [IDLE, IDLE], false)).toEqual([{ id: IDLE, result: 'archived' }]);
      expect(endedAt(db, IDLE)).toEqual(expect.any(Number));
      expect(await keeper.archive(CLIENT_ID, [IDLE, ENDED, 'missing'], false)).toEqual([
        { id: IDLE, result: 'already_archived' },
        { id: ENDED, result: 'already_archived' },
        { id: 'missing', result: 'not_found' },
      ]);
      close();
    });

    it('takes no member of a crew, and no lead whose crew works', async () => {
      const { keeper, db, close } = await withSessions({
        isEnabled: () => true, hides: (id) => id === SERVER_MINTED,
        effectiveStatus: (row, own) => (row.id === IDLE ? 'working' : own),
        leadEnded: () => Promise.resolve(), summaryOf: () => null, leadOf: () => null,
      });
      expect((await keeper.archive(CLIENT_ID, [SERVER_MINTED], true))[0].result).toBe('refused');
      expect((await keeper.archive(CLIENT_ID, [IDLE], false))[0].result).toBe('refused');
      expect(keeper.list(CLIENT_ID, {}).find((s) => s.id === IDLE)?.status).toBe('working');
      expect(endedAt(db, IDLE)).toBeNull();
      close();
    });

    it('refuses a working or pinned session without force, and the caller always', async () => {
      const { keeper, db, runner, close } = await withSessions();
      db.update(sessions).set({ pinnedAt: 1 }).where(eq(sessions.id, IDLE)).run();
      const refused = await keeper.archive(CLIENT_ID, [SERVER_MINTED, IDLE, CLIENT_ID], false);
      expect(refused.map((o) => o.result)).toEqual(['refused', 'refused', 'refused']);
      expect(endedAt(db, SERVER_MINTED)).toBeNull();
      expect(endedAt(db, IDLE)).toBeNull();

      const forced = await keeper.archive(CLIENT_ID, [SERVER_MINTED, IDLE, CLIENT_ID], true);
      expect(forced.map((o) => o.result)).toEqual(['archived', 'archived', 'refused']);
      expect(runner.status(SERVER_MINTED)).toBeUndefined();
      // The trash's drop: ended and unpinned in one write.
      expect(db.select({ at: sessions.pinnedAt }).from(sessions).where(eq(sessions.id, IDLE)).get()?.at).toBeNull();
      expect(runner.status(CLIENT_ID)).toBeDefined();
      close();
    });

    it('refuses a session that has not started without force, and discards it with force', async () => {
      const { keeper, db, close } = await withSessions();
      const [refused] = await keeper.archive(CLIENT_ID, [NOT_STARTED], false);
      expect(refused).toMatchObject({ id: NOT_STARTED, result: 'refused' });
      expect(db.select().from(sessions).where(eq(sessions.id, NOT_STARTED)).get()).toBeDefined();
      expect(await keeper.archive(CLIENT_ID, [NOT_STARTED], true)).toEqual([{ id: NOT_STARTED, result: 'discarded' }]);
      expect(db.select().from(sessions).where(eq(sessions.id, NOT_STARTED)).get()).toBeUndefined();
      expect(db.select().from(sessionSetups).where(eq(sessionSetups.sessionId, NOT_STARTED)).get()).toBeUndefined();
      close();
    });
  });
});

describe('POST /api/sessions with a harness', () => {
  const CLIENT_ID = '7a1c2e3f-4b5d-4e6f-8a9b-0c1d2e3f4a5b';
  const harnessSteps = [
    { id: 'read', title: 'Read the task', instructions: 'Read {{task}}.', mode: 'auto' as const, doneWhen: 'it is understood' },
    { id: 'build', title: 'Build it', instructions: 'Build.', mode: 'gate' as const, doneWhen: 'it works' },
  ];

  /**
   * A real Runner over an SDK fake that records every user message it is fed
   * and answers nothing, and a real harness behind the routes: the point is
   * what the session's first turn was, and that a refused launch spawned
   * nothing and wrote nothing.
   */
  function makeHarnessLaunchApp(opts: { enabled?: boolean; alerts?: boolean } = {}) {
    const db = openTmpDb('harness-launch');
    const hub = new Hub();
    const stored = new Map<string, string>([['harness_enabled', opts.enabled === false ? 'false' : 'true']]);
    const settings = { get: (k: string) => stored.get(k) ?? '', set: (k: string, v: string) => void stored.set(k, v) };
    const claudeDirs = testClaudeDirs(db, settings, '/nonexistent', { list: async () => [] });
    /** Each user message the CLI was handed: its text blocks, and the uuid it is written under. */
    const turns: { id: string; text: string; uuid?: string }[] = [];
    const runner = new Runner({
      hub,
      queryFn: (({ prompt, options }: any) => {
        async function* gen(): AsyncGenerator<any> {
          for await (const msg of prompt) {
            const text = (msg.message.content as any[]).filter((b) => b.type === 'text').map((b) => b.text).join('');
            turns.push({ id: options.sessionId, text, uuid: msg.uuid });
          }
        }
        return gen() as any;
      }) as any,
    });
    const harness = new HarnessService({
      db, isEnabled: () => stored.get('harness_enabled') === 'true',
      cwdOf: (id) => db.select({ cwd: sessions.cwd }).from(sessions).where(eq(sessions.id, id)).get()?.cwd,
      decisionPending: () => false, backgroundWork: () => false, isWaiting: () => false, send: () => null,
      askWatcher: async () => 'STOP', askDrafter: async () => '', askReviewer: async () => '',
      git: async () => ({ ok: false, output: 'not a git repository' }), publish: () => {},
      publishMessage: (sessionId, message) => void published.push({ sessionId, message }),
    });
    const published: { sessionId: string; message: unknown }[] = [];
    const nameFromHarness = vi.fn(async () => false);
    const alerts = new AlertsService({
      db, isEnabled: () => opts.alerts === true, session: () => null, harness,
      onChange: () => {}, publishFired: () => {}, publishRow: () => {},
    });
    const app = Fastify();
    registerRoutes(app, {
      alerts, controlKey: 'session-key',
      harness, db, runner, hub, claudeDirs,
      registry: { get: () => undefined, all: () => [], rescan: () => {}, drop: () => {} },
      transcriptPath: (id, projectDir) => join('/nonexistent', projectDir, `${id}.jsonl`),
      subagents: new SubagentStore(),
      backgroundTasks: new BackgroundTaskStore(),
      terminals: new TerminalStore({ shell: { file: '/bin/sh', args: [] } }),
      recentTools: new RecentToolsStore(),
      git: gitStore,
      ide: ideStore,
      branchStatus: branchStatusStore,
      subagentTranscripts: new SubagentTranscripts(),
      errors: new ErrorLog({ db, hub }),
      titler: { ...stubTitler(), nameFromHarness },
      narrator: new Narrator({ db, queryFn: noNarrateQuery, model: () => '' }),
      // Every ref names a stored image, so a launch's attachments come back as entries.
      images: { put: () => null, putBytes: () => null, read: () => null, entry: (ref: string) => ({ ref, w: 4, h: 3, bytes: 10 }), bytes: () => null },
      imagesDir: '/nonexistent',
      files: { putBytes: () => null },
      remote: stubRemote(db, hub, { put: () => null, putBytes: () => null, read: () => null, entry: () => null, bytes: () => null }, '/nonexistent', settings),
      settings,
      mcpFor: () => noMcp,
      retention: retentionFor(db),
    });
    const made = harness.createTemplate({
      name: 'ClickUp task', description: '', tags: [],
      inputs: [{ key: 'task', label: 'Task link' }, { key: 'notes', label: 'Notes', hint: 'optional' }],
      steps: harnessSteps,
    });
    if (!made.ok) throw new Error(made.error);
    const launch = (payload: Record<string, unknown>, headers: Record<string, string> = {}) => app.inject({
      method: 'POST', url: '/api/sessions', headers,
      payload: { cwd: '/p', prompt: '', permissionMode: 'acceptEdits', sessionId: CLIENT_ID, ...payload },
    });
    return {
      app, db, runner, harness, turns, nameFromHarness, launch, published, alerts, templateId: made.value.id,
      close: () => { runner.dispose(); db.$client.close(); },
    };
  }

  /** Lets the fake CLI take what the runner queued for it. */
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('starts the session on the checklist: the kickoff is its first and only turn, recorded as the harness\'s', async () => {
    const { db, harness, turns, nameFromHarness, launch, templateId, close } = makeHarnessLaunchApp();
    const res = await launch({ harness: { templateId, inputs: { task: 'https://app.clickup.com/t/1' }, lucky: false } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ sessionId: CLIENT_ID });
    await settle();
    expect(turns).toHaveLength(1);
    expect(turns[0].text).toMatch(/^This session follows the Orbital harness "ClickUp task"/);
    expect(turns[0].text).toContain('Read https://app.clickup.com/t/1.');
    expect(turns[0].text).not.toContain('A note from the user');
    const h = harness.get(CLIENT_ID);
    expect(h).toMatchObject({ templateId, inputs: { task: 'https://app.clickup.com/t/1', notes: '' } });
    // The kickoff is marked as Orbital's under the uuid it went out with, and began step 1.
    expect([...harness.messagesOf(CLIENT_ID)]).toEqual([[turns[0].uuid, { kind: 'kickoff', step: 0 }]]);
    expect(h?.state[0]).toMatchObject({ status: 'active', startMessageUuid: turns[0].uuid });
    expect(nameFromHarness).toHaveBeenCalledWith(CLIENT_ID, expect.stringContaining('Harness: ClickUp task'));
    expect(db.select({ id: sessions.id }).from(sessions).all()).toEqual([{ id: CLIENT_ID }]);
    close();
  });

  it('appends a prompt to the kickoff as the user\'s note, in the same one turn', async () => {
    const { turns, launch, templateId, close } = makeHarnessLaunchApp();
    const res = await launch({ prompt: '  Mind the mobile layout.  ', harness: { templateId, inputs: { task: 'T-1' }, lucky: false } });
    expect(res.statusCode).toBe(201);
    await settle();
    expect(turns).toHaveLength(1);
    expect(turns[0].text).toMatch(/^This session follows the Orbital harness/);
    expect(turns[0].text.endsWith('\n\nA note from the user for step 1:\n\nMind the mobile layout.')).toBe(true);
    close();
  });


  it('arms the steps the user left lit together with the harness, and nothing for an agent\'s launch', async () => {
    const mine = makeHarnessLaunchApp({ alerts: true });
    const lit = harnessSteps[0].id;
    const res = await mine.launch({ harness: { templateId: mine.templateId, inputs: { task: 'T-1' }, lucky: false }, ringSteps: [lit, 'no-such-step'] });
    expect(res.statusCode).toBe(201);
    expect(mine.alerts.armed(CLIENT_ID).map((a) => a.moment)).toEqual([{ kind: 'step', stepId: lit }]);
    mine.close();

    const agents = makeHarnessLaunchApp({ alerts: true });
    await agents.launch(
      { harness: { templateId: agents.templateId, inputs: { task: 'T-1' }, lucky: false }, ringSteps: [lit] },
      { 'x-orbital-control': 'session-key' },
    );
    expect(agents.alerts.armed(CLIENT_ID)).toEqual([]);
    agents.close();

    const off = makeHarnessLaunchApp();
    await off.launch({ harness: { templateId: off.templateId, inputs: { task: 'T-1' }, lucky: false }, ringSteps: [lit] });
    expect(off.alerts.armed(CLIENT_ID)).toEqual([]);
    expect((await off.launch({ ringSteps: 'build' })).statusCode).toBe(400);
    off.close();
  });
  it('carries the launch\'s images on the kickoff\'s harness_message, and none without attachments', async () => {
    const ref = `${'a'.repeat(64)}.png`;
    const { published, launch, templateId, close } = makeHarnessLaunchApp();
    await launch({ attachments: [ref], harness: { templateId, inputs: { task: 'T-1' }, lucky: false } });
    expect(published).toEqual([{
      sessionId: CLIENT_ID,
      message: expect.objectContaining({ kind: 'kickoff', step: 0, images: [{ ref, w: 4, h: 3, bytes: 10 }] }),
    }]);
    close();
    const plain = makeHarnessLaunchApp();
    await plain.launch({ harness: { templateId: plain.templateId, inputs: { task: 'T-1' }, lucky: false } });
    expect(plain.published).toHaveLength(1);
    expect(plain.published[0].message).not.toHaveProperty('images');
    plain.close();
  });

  it('a spawn that fails leaves no harness and no log behind for the session that never was', async () => {
    const { runner, harness, launch, templateId, close } = makeHarnessLaunchApp();
    vi.spyOn(runner, 'start').mockRejectedValueOnce(new Error('spawn failed'));
    const res = await launch({ harness: { templateId, inputs: { task: 'T-1' }, lucky: true } });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(harness.get(CLIENT_ID)).toBeNull();
    expect(harness.events(CLIENT_ID)).toEqual([]);
    close();
  });

  it('applies Feeling lucky only where it differs from the template\'s default', async () => {
    const { harness, launch, templateId, close } = makeHarnessLaunchApp();
    await launch({ harness: { templateId, inputs: { task: 'T-1' }, lucky: true } });
    expect(harness.get(CLIENT_ID)?.options.lucky).toBe(true);
    expect(harness.events(CLIENT_ID).map((e) => e.kind)).toContain('options');
    close();
  });

  it('refuses a missing input, an unknown template, a draft and another project\'s, before anything spawns', async () => {
    const { db, runner, harness, turns, launch, templateId, close } = makeHarnessLaunchApp();
    const draft = harness.createTemplate({ name: 'Draft', description: '', tags: [], inputs: [], steps: harnessSteps, draft: true });
    const elsewhere = harness.createTemplate({
      name: 'Billing', description: '', tags: [], inputs: [], steps: harnessSteps, scope: { kind: 'project', root: '/work/billing' },
    });
    if (!draft.ok || !elsewhere.ok) throw new Error('templates');
    for (const [body, status, error] of [
      [{ templateId, inputs: { task: '  ' }, lucky: false }, 400, 'Task link is required'],
      [{ templateId: String(templateId), inputs: {}, lucky: false }, 400, 'templateId must be a number'],
      [{ templateId: 999, inputs: {}, lucky: false }, 404, 'template not found'],
      [{ templateId: draft.value.id, inputs: {}, lucky: false }, 404, 'template not found'],
      [{ templateId: elsewhere.value.id, inputs: {}, lucky: false }, 404, 'template not found'],
    ] as const) {
      const res = await launch({ harness: body });
      expect(res.statusCode, error).toBe(status);
      expect(res.json()).toEqual({ error });
    }
    expect(runner.active()).toEqual([]);
    expect(db.select({ id: sessions.id }).from(sessions).all()).toEqual([]);
    expect(harness.get(CLIENT_ID)).toBeNull();
    expect(turns).toEqual([]);
    close();
  });

  it('accepts a template of the repository a worktree belongs to', async () => {
    const repo = realpathSync(makeTmpDir('launch-repo'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: repo });
    const tree = join(repo, '.claude', 'worktrees', 'tray');
    execFileSync('git', ['worktree', 'add', '-q', tree], { cwd: repo });
    const { harness, launch, close } = makeHarnessLaunchApp();
    const scoped = harness.createTemplate({
      name: 'Repo only', description: '', tags: [], inputs: [], steps: harnessSteps, scope: { kind: 'project', root: repo },
    });
    if (!scoped.ok) throw new Error(scoped.error);
    const res = await launch({ cwd: tree, harness: { templateId: scoped.value.id, inputs: {}, lucky: false } });
    expect(res.statusCode).toBe(201);
    expect(harness.get(CLIENT_ID)?.templateId).toBe(scoped.value.id);
    close();
  });

  it('403s while the feature is off, and starts nothing', async () => {
    const { db, runner, launch, templateId, close } = makeHarnessLaunchApp({ enabled: false });
    const res = await launch({ harness: { templateId, inputs: { task: 'T-1' }, lucky: false } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'harness_disabled' });
    expect(runner.active()).toEqual([]);
    expect(db.select({ id: sessions.id }).from(sessions).all()).toEqual([]);
    close();
  });

  it('a repeated launch gets the first one\'s answer: one harness, one kickoff', async () => {
    const { harness, turns, launch, templateId, close } = makeHarnessLaunchApp();
    const body = { prompt: 'note', harness: { templateId, inputs: { task: 'T-1' }, lucky: false } };
    const [first, again] = await Promise.all([launch(body), launch(body)]);
    const later = await launch(body);
    for (const res of [first, again, later]) expect(res.json()).toEqual({ sessionId: CLIENT_ID });
    await settle();
    expect(turns).toHaveLength(1);
    expect(harness.messagesOf(CLIENT_ID).size).toBe(1);
    expect(harness.events(CLIENT_ID).filter((e) => e.kind === 'attached')).toHaveLength(1);
    close();
  });
});

// ---------------------------------------------------------------------------
// claude_code_version (task 3)
// ---------------------------------------------------------------------------

describe('claude_code_version', () => {
  it('resolves the bundled Claude Code CLI version, or nothing at all', () => {
    const version = resolveClaudeCodeVersion();
    // Never a placeholder: either a real dotted version or null.
    if (version !== null) expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('buildServer publishes it through GET /api/settings when resolvable', async () => {
    const dir = makeTmpDir('ver');
    const app = await buildServer({
      dbPath: join(dir, 'index.db'),
      claudeDir: join(dir, 'claude'),
      queryFn: (() => {}) as any,
    });
    const body = (await app.inject({ method: 'GET', url: '/api/settings' })).json();
    if (!sdkBundledCliAvailable()) {
      // Off darwin-arm64 the server asks a `claude` on the PATH instead of
      // reading the manifest; whatever it publishes is still a real version.
      if ('claude_code_version' in body) expect(body.claude_code_version).toMatch(/^\d+\.\d+\.\d+/);
      await app.close();
      return;
    }
    const expected = resolveClaudeCodeVersion();
    if (expected === null) {
      // Unresolvable: the key stays absent so the UI row stays hidden.
      expect('claude_code_version' in body).toBe(false);
    } else {
      expect(body.claude_code_version).toBe(expected);
    }
    // The rest of the settings payload is untouched.
    expect(body.default_model).toBe('sonnet');
    await app.close();
  });
});

// ---------------------------------------------------------------------------
// The error log (docs/superpowers/specs/2026-09-17-error-surface-design.md)
// ---------------------------------------------------------------------------

describe('error log routes', () => {
  let app: FastifyInstance;
  let db: ReturnType<typeof makeApp>['db'];
  let hub: Hub;
  let errors: ErrorLog;
  beforeEach(() => {
    const result = makeApp();
    app = result.app;
    db = result.db;
    hub = result.hub;
    errors = result.errors;
  });

  const post = (payload: unknown) =>
    app.inject({ method: 'POST', url: '/api/errors', payload: payload as any });

  it('GET /api/errors returns rows newest first with the whole-table unseen count', async () => {
    for (const message of ['one', 'two', 'three']) {
      errors.record({ source: 'server', kind: 'session_failed', message });
    }
    const body = (await app.inject({ method: 'GET', url: '/api/errors' })).json();
    expect(body.errors.map((e: any) => e.message)).toEqual(['three', 'two', 'one']);
    expect(body.unseen).toBe(3);
  });

  it('GET /api/errors pages with limit and before, and unseen stays the total', async () => {
    for (let i = 0; i < 5; i++) {
      errors.record({ source: 'server', kind: 'session_failed', message: `e${i}` });
    }
    const first = (await app.inject({ method: 'GET', url: '/api/errors?limit=2' })).json();
    expect(first.errors.map((e: any) => e.message)).toEqual(['e4', 'e3']);
    // Not 2: the count is of the table, not of the page.
    expect(first.unseen).toBe(5);
    const next = (
      await app.inject({ method: 'GET', url: `/api/errors?limit=2&before=${first.errors[1].id}` })
    ).json();
    expect(next.errors.map((e: any) => e.message)).toEqual(['e2', 'e1']);
  });

  it('POST /api/errors records the browser\'s own failure and publishes it', async () => {
    const received = subscribeFake(hub, 'errors');
    const res = await post({
      kind: 'api_request',
      message: 'rename failed',
      detail: 'HTTP 500\n{"error":"boom"}',
      context: { url: '/api/sessions/s1', status: 500 },
      sessionId: 's1',
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.error).toMatchObject({
      source: 'web',
      kind: 'api_request',
      message: 'rename failed',
      sessionId: 's1',
      context: { url: '/api/sessions/s1', status: 500 },
      seenAt: null,
    });
    expect(body.unseen).toBe(1);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ topic: 'errors', event: 'error', unseen: 1 });
    expect(received[0].error.message).toBe('rename failed');
  });

  it('POST /api/errors cannot be told it came from the server', async () => {
    const body = (await post({ source: 'server', kind: 'render_crash', message: 'boom' })).json();
    expect(body.error.source).toBe('web');
    const listed = (await app.inject({ method: 'GET', url: '/api/errors' })).json();
    expect(listed.errors[0].source).toBe('web');
  });

  it('POST /api/errors takes the transcript check\'s gap report', async () => {
    const res = await post({ kind: 'transcript_gap', message: 'reloaded', sessionId: null });
    expect(res.statusCode).toBe(200);
    expect(res.json().error.kind).toBe('transcript_gap');
  });

  it('POST /api/errors rejects a missing message and an unknown kind', async () => {
    const noMessage = await post({ kind: 'api_request', message: '   ' });
    expect(noMessage.statusCode).toBe(400);
    expect(noMessage.json()).toEqual({ error: 'message is required' });

    const badKind = await post({ kind: 'session_exploded', message: 'boom' });
    expect(badKind.statusCode).toBe(400);
    expect(badKind.json()).toEqual({ error: 'kind is invalid' });

    // Nothing was written by either attempt.
    expect((await app.inject({ method: 'GET', url: '/api/errors' })).json().errors).toEqual([]);
  });

  it('POST /api/errors/seen stamps a list of ids, then all of them', async () => {
    const ids = ['a', 'b', 'c'].map(
      (m) => errors.record({ source: 'server', kind: 'session_failed', message: m }).id,
    );
    const some = await app.inject({
      method: 'POST', url: '/api/errors/seen', payload: { ids: [ids[0]] },
    });
    expect(some.json()).toEqual({ ok: true, unseen: 2 });

    const all = await app.inject({
      method: 'POST', url: '/api/errors/seen', payload: { all: true },
    });
    expect(all.json()).toEqual({ ok: true, unseen: 0 });
    // The list is an inbox — read rows leave it but stay in the table.
    const listed = (await app.inject({ method: 'GET', url: '/api/errors' })).json();
    expect(listed).toEqual({ errors: [], unseen: 0 });
    expect(db.$client.prepare('SELECT COUNT(*) AS n FROM errors').get()).toEqual({ n: 3 });
  });

  it('POST /api/errors/seen rejects a body that is neither ids nor all', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/errors/seen', payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'ids must be an array of numbers' });
  });

  it('there is no delete route — the log is a history the API cannot empty', async () => {
    errors.record({ source: 'server', kind: 'session_failed', message: 'stays' });
    const res = await app.inject({ method: 'DELETE', url: '/api/errors' });
    expect(res.statusCode).toBe(404);
    expect(db.$client.prepare('SELECT COUNT(*) AS n FROM errors').get()).toEqual({ n: 1 });
  });
});

// The hole's index total. Spec: docs/superpowers/specs/2026-09-18-tag-clusters-design.md § 4.
describe('session count', () => {
  it('GET /api/sessions/count returns the whole index total, unpaged', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/count' });
    expect(res.json()).toEqual({ total: 2 });
  });
});

// A session ends only when the user ends it, and comes back when they write
// to it or take the End back.
// Spec: docs/superpowers/specs/2026-09-24-sessions-end-only-by-hand-design.md § 1.
describe('ending and reopening', () => {
  let app: FastifyInstance;
  let db: ReturnType<typeof makeApp>['db'];
  let hub: Hub;
  let runner: ReturnType<typeof makeApp>['runner'];

  beforeEach(() => {
    ({ app, db, hub, runner } = makeApp());
    db.insert(sessions)
      .values({ id: 'w1', projectDir: 'p', cwd: '/w/z', source: 'web', lastAt: 50, endedAt: 1234 })
      .run();
  });

  const rowOf = (id: string) =>
    db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;

  it('POST /api/sessions/:id/reopen clears ended_at and publishes the session as idle', async () => {
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({ method: 'POST', url: '/api/sessions/w1/reopen' });
    expect(res.statusCode).toBe(200);
    expect(rowOf('w1').ended_at).toBeNull();
    expect(received).toContainEqual(
      expect.objectContaining({ event: 'upsert', session: expect.objectContaining({ id: 'w1', status: 'idle' }) }),
    );
  });

  it('POST /api/sessions/:id/reopen 404s an unknown session', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/sessions/nope/reopen' });
    expect(res.statusCode).toBe(404);
  });

  // A terminal session's end is its CLI exiting; no stamp can take that back.
  it('POST /api/sessions/:id/reopen refuses a terminal session with 409', async () => {
    db.update(sessions).set({ endedAt: 99 }).where(eq(sessions.id, 's2')).run();
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s2/reopen' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'terminal_session' });
    expect(rowOf('s2').ended_at).toBe(99);
  });

  it('a delivered message reopens an ended session', async () => {
    // w1 is inactive in the runner, so this goes down the revive path.
    await app.inject({
      method: 'POST', url: '/api/sessions/w1/messages', payload: { text: 'continue' },
    });
    expect(rowOf('w1').ended_at).toBeNull();
  });

  it('a revive that fails leaves the session ended', async () => {
    runner.start = async () => { throw new Error('spawn failed'); };
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/w1/messages', payload: { text: 'continue' },
    });
    expect(res.statusCode).toBe(500);
    expect(rowOf('w1').ended_at).toBe(1234);
  });

  // The trash's drop of a pinned session: an end and an unpin sent apart
  // published a row ended-but-pinned in between, and the planet faded back in.
  it('POST /api/sessions/:id/end with unpin ends and unpins in one publish', async () => {
    db.update(sessions).set({ endedAt: null, pinnedAt: 77 }).where(eq(sessions.id, 'w1')).run();
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/w1/end', payload: { unpin: true },
    });
    expect(res.statusCode).toBe(200);
    expect(rowOf('w1').ended_at).toEqual(expect.any(Number));
    expect(rowOf('w1').pinned_at).toBeNull();
    const upserts = received.filter((m) => m.event === 'upsert' && m.session.id === 'w1');
    expect(upserts.length).toBeGreaterThan(0);
    for (const m of upserts) expect(m.session).toMatchObject({ status: 'ended', pinnedAt: null });
  });

  it('POST /api/sessions/:id/end without unpin keeps the pin', async () => {
    db.update(sessions).set({ endedAt: null, pinnedAt: 77 }).where(eq(sessions.id, 'w1')).run();
    await app.inject({ method: 'POST', url: '/api/sessions/w1/end' });
    expect(rowOf('w1').pinned_at).toBe(77);
  });

  it('GET /api/sessions/:id returns the session alone, with no lineage', async () => {
    const body = res200(await app.inject({ method: 'GET', url: '/api/sessions/w1' }));
    expect(Object.keys(body)).toEqual(['session']);
    expect(body.session).toMatchObject({ id: 'w1', status: 'ended' });
    expect(body.session).not.toHaveProperty('parentId');
  });
});

// Pinned sessions: the manual exemption from the release timer.
// Spec: docs/superpowers/specs/2026-09-20-pinned-sessions-design.md § Server.
describe('pinned sessions', () => {
  let app: FastifyInstance;
  let db: ReturnType<typeof makeApp>['db'];
  let hub: Hub;

  beforeEach(() => {
    ({ app, db, hub } = makeApp());
  });

  const rowOf = (id: string) =>
    db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;

  it('PUT /api/sessions/:id/pinned stamps pinned_at and publishes the upsert', async () => {
    const received = subscribeFake(hub, 'sessions');
    const res = await app.inject({
      method: 'PUT', url: '/api/sessions/s2/pinned', payload: { pinned: true },
    });
    expect(res.statusCode).toBe(200);
    expect(typeof rowOf('s2').pinned_at).toBe('number');
    expect(received[0]).toMatchObject({
      event: 'upsert',
      session: { id: 's2', pinnedAt: rowOf('s2').pinned_at },
    });
  });

  it('PUT /api/sessions/:id/pinned with pinned:false clears the stamp', async () => {
    await app.inject({ method: 'PUT', url: '/api/sessions/s2/pinned', payload: { pinned: true } });
    const res = await app.inject({
      method: 'PUT', url: '/api/sessions/s2/pinned', payload: { pinned: false },
    });
    expect(res.statusCode).toBe(200);
    expect(rowOf('s2').pinned_at).toBeNull();
  });

  it('PUT /api/sessions/:id/pinned 404s an unknown session and 400s a non-boolean body', async () => {
    const missing = await app.inject({
      method: 'PUT', url: '/api/sessions/nope/pinned', payload: { pinned: true },
    });
    expect(missing.statusCode).toBe(404);
    const bad = await app.inject({
      method: 'PUT', url: '/api/sessions/s2/pinned', payload: { pinned: 'yes' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'pinned must be a boolean' });
  });

  it('a delivered message reopens a pinned ended session and leaves the pin', async () => {
    await app.inject({ method: 'PUT', url: '/api/sessions/s2/pinned', payload: { pinned: true } });
    const pinnedAt = rowOf('s2').pinned_at;
    db.update(sessions).set({ endedAt: 123 }).where(eq(sessions.id, 's2')).run();
    // s2 is inactive in the runner, so this goes down the revive path.
    await app.inject({
      method: 'POST', url: '/api/sessions/s2/messages', payload: { text: 'continue' },
    });
    const row = rowOf('s2');
    expect(row.ended_at).toBeNull();
    expect(row.pinned_at).toBe(pinnedAt);
  });

  // Pinned rows have to arrive with the first page whatever their age — the
  // sidebar's `offset: visible.length` paging depends on client accumulation
  // matching server order, so the ordering belongs in the SQL, not a re-sort.
  it('GET /api/sessions puts pinned rows first, in pin order, ahead of newer rows', async () => {
    db.insert(sessions)
      .values({ id: 's3', projectDir: 'p', cwd: '/w/z', title: 'newest', lastAt: 300, source: 'terminal' })
      .run();
    // s2 (lastAt 100) pinned first, s1 (lastAt 200) second: pin order, not age.
    await app.inject({ method: 'PUT', url: '/api/sessions/s2/pinned', payload: { pinned: true } });
    db.update(sessions).set({ pinnedAt: 1 }).where(eq(sessions.id, 's2')).run();
    db.update(sessions).set({ pinnedAt: 2 }).where(eq(sessions.id, 's1')).run();
    const listed = res200(await app.inject({ method: 'GET', url: '/api/sessions' }));
    expect(listed.sessions.map((s: any) => s.id)).toEqual(['s2', 's1', 's3']);
  });

  it('GET /api/sessions/:id carries pinnedAt on the wire', async () => {
    await app.inject({ method: 'PUT', url: '/api/sessions/s2/pinned', payload: { pinned: true } });
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s2' });
    expect(typeof res.json().session.pinnedAt).toBe('number');
  });
});

// The file viewer's read (spec 2026-09-19-file-viewer-design § Server). The
// seeded sessions carry fake cwds like /w/x, so these tests add a session
// whose cwd is a real tmpdir and put the fixtures there.
describe('GET /api/files', () => {
  let app: FastifyInstance;
  let cwd: string;

  beforeEach(() => {
    const result = makeApp();
    app = result.app;
    cwd = makeTmpDir('files');
    result.db
      .insert(sessions)
      .values({
        id: 'sf', projectDir: 'p', cwd, title: 'file viewer', lastAt: 300,
        source: 'web', permissionMode: null,
      })
      .run();
  });

  const get = (session: string, path?: string) =>
    app.inject({
      method: 'GET',
      url: `/api/files?session=${encodeURIComponent(session)}${
        path !== undefined ? `&path=${encodeURIComponent(path)}` : ''
      }`,
    });

  it('400s when session or path is missing or empty', async () => {
    for (const url of ['/api/files', '/api/files?session=sf', '/api/files?path=a.txt', '/api/files?session=sf&path=']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'missing_params' });
    }
  });

  it('404s an unknown session', async () => {
    const res = await get('nope', 'a.txt');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('200s a readable file with content, size, mtimeMs and lines', async () => {
    writeFileSync(join(cwd, 'notes.md'), '# hi\nsecond line');
    const res = await get('sf', 'notes.md');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ content: '# hi\nsecond line', lines: 2 });
    expect(body.size).toBe(Buffer.byteLength('# hi\nsecond line'));
    expect(body.mtimeMs).toBeTypeOf('number');
  });

  it('403s a path outside the session cwd', async () => {
    const outside = makeTmpDir('outside');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    const res = await get('sf', join(outside, 'secret.txt'));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'outside_cwd' });
  });

  it('403s a ../ traversal shape — it never reaches a file', async () => {
    const outside = makeTmpDir('outside');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    // A sibling tmpdir reached by climbing out of cwd.
    const res = await get('sf', `../${basename(outside)}/secret.txt`);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'outside_cwd' });
  });

  it('404s a file that is not on disk', async () => {
    const res = await get('sf', 'ghost.txt');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('413s a file over FILE_PREVIEW_MAX_BYTES, size measured', async () => {
    const size = FILE_PREVIEW_MAX_BYTES + 1;
    writeFileSync(join(cwd, 'big.log'), Buffer.alloc(size));
    const res = await get('sf', 'big.log');
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: 'too_large', size });
  });

  it('415s a binary file with its media type', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    writeFileSync(join(cwd, 'pic.png'), bytes);
    const res = await get('sf', 'pic.png');
    expect(res.statusCode).toBe(415);
    expect(res.json()).toEqual({ error: 'binary', size: bytes.length, mediaType: 'image/png' });
  });

  it('treats a :line suffix as part of the path — the client strips it, not us', async () => {
    writeFileSync(join(cwd, 'a.ts'), 'x');
    // `a.ts:12` names nothing on disk; the server never parses it apart.
    const res = await get('sf', 'a.ts:12');
    expect(res.statusCode).toBe(404);
  });
});

// Files the session named (spec 2026-10-03-api-token-and-named-files-design
// § 2): outside the cwd, the viewer reads an absolute path the session's
// transcript names, and nothing else.
describe('GET /api/files — files the session named', () => {
  it('reads a named file outside the cwd and refuses an unnamed one', async () => {
    const projectsDir = makeTmpDir('named-routes');
    const outside = makeTmpDir('named-outside');
    const named = join(outside, 'named.txt');
    const unnamed = join(outside, 'unnamed.txt');
    writeFileSync(named, 'named by the agent');
    writeFileSync(unnamed, 'never mentioned');
    mkdirSync(join(projectsDir, 'p'), { recursive: true });
    writeFileSync(
      join(projectsDir, 'p', 'sn.jsonl'),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `Wrote ${named}` }] } }) + '\n',
    );
    const { app, db } = makeApp({ projectsDir });
    db.insert(sessions)
      .values({
        id: 'sn', projectDir: 'p', cwd: makeTmpDir('named-cwd'), title: 'named', lastAt: 300,
        source: 'web', permissionMode: null,
      })
      .run();
    const get = (path: string) =>
      app.inject({ method: 'GET', url: `/api/files?session=sn&path=${encodeURIComponent(path)}` });

    const ok = await get(named);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().content).toBe('named by the agent');
    const refused = await get(unnamed);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: 'outside_cwd' });
  });
});

describe('GET /api/files/image', () => {
  let app: FastifyInstance;
  let cwd: string;

  beforeEach(() => {
    const result = makeApp();
    app = result.app;
    cwd = makeTmpDir('images');
    result.db
      .insert(sessions)
      .values({
        id: 'si', projectDir: 'p', cwd, title: 'image paths', lastAt: 300,
        source: 'web', permissionMode: null,
      })
      .run();
  });

  const get = (session: string, path?: string) =>
    app.inject({
      method: 'GET',
      url: `/api/files/image?session=${encodeURIComponent(session)}${
        path !== undefined ? `&path=${encodeURIComponent(path)}` : ''
      }`,
    });

  it('400s missing params and 404s an unknown session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/files/image?session=si' })).statusCode).toBe(400);
    expect((await get('nope', 'a.png')).statusCode).toBe(404);
  });

  it('serves the bytes with the type the extension names, uncached', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    mkdirSync(join(cwd, 'art'));
    writeFileSync(join(cwd, 'art', 'shot.PNG'), bytes);
    const res = await get('si', 'art/shot.PNG');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.rawPayload.equals(bytes)).toBe(true);
  });

  it('serves an SVG sandboxed, so its scripts never run on our origin', async () => {
    writeFileSync(join(cwd, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const res = await get('si', 'logo.svg');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/svg+xml');
    expect(res.headers['content-security-policy']).toContain('sandbox');
  });

  it('403s a path outside the cwd, a symlink out included', async () => {
    const outside = makeTmpDir('outside');
    writeFileSync(join(outside, 'secret.png'), 'x');
    expect((await get('si', join(outside, 'secret.png'))).statusCode).toBe(403);
    expect((await get('si', `../${basename(outside)}/secret.png`)).statusCode).toBe(403);
    symlinkSync(join(outside, 'secret.png'), join(cwd, 'link.png'));
    expect((await get('si', 'link.png')).statusCode).toBe(403);
  });

  it('415s a file that is not an image, so this never becomes a second text read', async () => {
    writeFileSync(join(cwd, '.env'), 'TOKEN=secret');
    writeFileSync(join(cwd, 'notes.md'), '# hi');
    expect((await get('si', '.env')).statusCode).toBe(415);
    expect((await get('si', 'notes.md')).statusCode).toBe(415);
  });

  it('404s a missing file and 413s one over FILE_PREVIEW_MAX_BYTES', async () => {
    expect((await get('si', 'ghost.png')).statusCode).toBe(404);
    writeFileSync(join(cwd, 'huge.png'), Buffer.alloc(FILE_PREVIEW_MAX_BYTES + 1));
    expect((await get('si', 'huge.png')).statusCode).toBe(413);
  });

  it('serves a PDF inside the cwd as application/pdf, sandboxed, within the same bounds', async () => {
    const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
    writeFileSync(join(cwd, 'report.pdf'), pdf);
    const res = await get('si', 'report.pdf');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.rawPayload.equals(pdf)).toBe(true);

    const outside = makeTmpDir('outside-pdf');
    writeFileSync(join(outside, 'secret.pdf'), pdf);
    expect((await get('si', join(outside, 'secret.pdf'))).statusCode).toBe(403);
    writeFileSync(join(cwd, 'huge.pdf'), Buffer.alloc(FILE_PREVIEW_MAX_BYTES + 1));
    expect((await get('si', 'huge.pdf')).statusCode).toBe(413);
  });
});

describe('GET /api/files/locate', () => {
  let app: FastifyInstance;
  let cwd: string;

  beforeEach(() => {
    const result = makeApp();
    app = result.app;
    cwd = makeTmpDir('locate');
    result.db
      .insert(sessions)
      .values({
        id: 'sl', projectDir: 'p', cwd, title: 'locate paths', lastAt: 300,
        source: 'web', permissionMode: null,
      })
      .run();
  });

  const get = (session: string, path: string) =>
    app.inject({
      method: 'GET',
      url: `/api/files/locate?session=${encodeURIComponent(session)}&path=${encodeURIComponent(path)}`,
    });

  it('answers the absolute path of a relative path inside the cwd', async () => {
    mkdirSync(join(cwd, 'art'));
    writeFileSync(join(cwd, 'art', 'shot.png'), 'x');
    const res = await get('sl', 'art/shot.png');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ path: join(realpathSync(cwd), 'art', 'shot.png') });
  });

  it('400s missing params, 404s an unknown session or a missing file, 403s a path outside', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/files/locate?session=sl' })).statusCode).toBe(400);
    expect((await get('nope', 'a.png')).statusCode).toBe(404);
    expect((await get('sl', 'ghost.png')).statusCode).toBe(404);
    const outside = makeTmpDir('locate-outside');
    writeFileSync(join(outside, 'secret.png'), 'x');
    expect((await get('sl', join(outside, 'secret.png'))).statusCode).toBe(403);
    expect((await get('sl', `../${basename(outside)}/secret.png`)).statusCode).toBe(403);
  });
});

describe('GET /api/files/find', () => {
  const find = (app: FastifyInstance, session: string, name: string) =>
    app.inject({
      method: 'GET',
      url: `/api/files/find?session=${encodeURIComponent(session)}&name=${encodeURIComponent(name)}`,
    });

  /** A session in a fresh directory, with an optional transcript naming `named`. */
  function sessionIn(cwd: string, named: string[] = [], fileListings?: ListingCache) {
    const projectsDir = makeTmpDir('find-projects');
    mkdirSync(join(projectsDir, 'p'), { recursive: true });
    writeFileSync(
      join(projectsDir, 'p', 'sf.jsonl'),
      named.map((path) => JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: path } }] },
      }) + '\n').join(''),
    );
    const { app, db } = makeApp({ projectsDir, fileListings });
    db.insert(sessions)
      .values({ id: 'sf', projectDir: 'p', cwd, title: 'find', lastAt: 300, source: 'web', permissionMode: null })
      .run();
    return app;
  }

  function write(root: string, rel: string): void {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), 'x');
  }

  it('400s what is not a bare name, and 404s an unknown session', async () => {
    const app = sessionIn(makeTmpDir('find'));
    for (const url of ['/api/files/find', '/api/files/find?session=sf', '/api/files/find?name=a.ts']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(400);
    }
    for (const name of ['src/a.ts', '../a.ts', '..', '.', 'a\\b.ts', '/etc/hosts', '.env', 'a.ts:3', 'README', 'font.woff2']) {
      const res = await find(app, 'sf', name);
      expect(res.statusCode, name).toBe(400);
      expect(res.json()).toEqual({ error: 'not_a_name' });
    }
    expect((await find(app, 'nope', 'a.ts')).statusCode).toBe(404);
  });

  it('lists a git tree\'s tracked and new files by name, leaving out ignored ones', async () => {
    const cwd = makeTmpDir('find-git');
    execFileSync('git', ['init', '-q'], { cwd });
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\ngen/\n');
    write(cwd, 'src/index.ts');
    write(cwd, 'web/src/lib/index.ts');
    write(cwd, 'node_modules/pkg/index.ts');
    write(cwd, 'gen/index.ts');
    execFileSync('git', ['add', 'src/index.ts', '.gitignore'], { cwd });
    // Untracked, not ignored: a file the agent has just written.
    write(cwd, 'index.ts');
    const res = await find(sessionIn(cwd), 'sf', 'index.ts');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      matches: [
        { path: join(cwd, 'index.ts'), relative: 'index.ts', touched: false },
        { path: join(cwd, 'src/index.ts'), relative: 'src/index.ts', touched: false },
        { path: join(cwd, 'web/src/lib/index.ts'), relative: 'web/src/lib/index.ts', touched: false },
      ],
      more: 0,
    });
  });

  it('walks a directory outside git, skipping dependencies, and puts what the session touched first', async () => {
    const cwd = makeTmpDir('find-walk');
    write(cwd, 'a.md');
    write(cwd, 'deep/er/a.md');
    write(cwd, 'node_modules/x/a.md');
    const res = await find(sessionIn(cwd, [join(cwd, 'deep/er/a.md')]), 'sf', 'a.md');
    expect(res.json().matches).toEqual([
      { path: join(cwd, 'deep/er/a.md'), relative: 'deep/er/a.md', touched: true },
      { path: join(cwd, 'a.md'), relative: 'a.md', touched: false },
    ]);
  });

  it('drops a symlink out of the sandbox, and a directory that carries the name', async () => {
    const cwd = makeTmpDir('find-link');
    const outside = makeTmpDir('find-outside');
    writeFileSync(join(outside, 'secret.ts'), 'x');
    symlinkSync(join(outside, 'secret.ts'), join(cwd, 'secret.ts'));
    mkdirSync(join(cwd, 'dir.ts'));
    write(cwd, 'dir.ts/inner.ts');
    const app = sessionIn(cwd);
    expect((await find(app, 'sf', 'secret.ts')).json()).toEqual({ matches: [], more: 0 });
    expect((await find(app, 'sf', 'dir.ts')).json()).toEqual({ matches: [], more: 0 });
  });

  it('answers FIND_LIST_MAX matches, shortest path first, and counts the rest', async () => {
    const cwd = makeTmpDir('find-many');
    const total = FIND_LIST_MAX + 3;
    for (let i = 0; i < total; i++) write(cwd, `d${i}/x.ts`);
    const body = (await find(sessionIn(cwd), 'sf', 'x.ts')).json();
    expect(body.matches).toHaveLength(FIND_LIST_MAX);
    expect(body.matches[0].relative).toBe('d0/x.ts');
    expect(body.more).toBe(3);
  });

  it('does not let a tree\'s own git config run a command while listing it', async () => {
    const cwd = makeTmpDir('find-fsmonitor');
    execFileSync('git', ['init', '-q'], { cwd });
    write(cwd, 'a.ts');
    execFileSync('git', ['add', 'a.ts'], { cwd });
    const marker = join(makeTmpDir('find-fsmonitor-marker'), 'ran');
    const hook = join(cwd, 'hook.sh');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(hook, 0o755);
    execFileSync('git', ['config', 'core.fsmonitor', hook], { cwd });
    const res = await find(sessionIn(cwd), 'sf', 'a.ts');
    expect(res.json().matches.map((m: { relative: string }) => m.relative)).toEqual(['a.ts']);
    expect(existsSync(marker)).toBe(false);
  });

  it('never lists the home directory', async () => {
    const listed: string[] = [];
    const listings = new ListingCache({
      list: async (dir) => {
        listed.push(dir);
        return ['a.ts'];
      },
    });
    const res = await find(sessionIn(homedir(), [], listings), 'sf', 'a.ts');
    expect(res.json()).toEqual({ matches: [], more: 0 });
    expect(listed).toEqual([]);
  });
});

describe('GET /api/sessions/:id/media', () => {
  it('404s an unknown session', async () => {
    const { app } = makeApp();
    expect((await app.inject({ method: 'GET', url: '/api/sessions/nope/media' })).statusCode).toBe(404);
  });

  it('lists the media of the transcript the panel shows, a named path located on disk', async () => {
    const projectsDir = makeTmpDir('media-routes');
    const cwd = makeTmpDir('media-cwd');
    writeFileSync(join(cwd, 'shot.png'), 'png');
    mkdirSync(join(projectsDir, 'p'), { recursive: true });
    const at = new Date(Date.now() + 60_000).toISOString();
    writeFileSync(
      join(projectsDir, 'p', 'sm.jsonl'),
      JSON.stringify({
        type: 'assistant', uuid: 'a1', cwd, timestamp: at,
        message: { role: 'assistant', content: [{ type: 'text', text: 'Saved ./shot.png and ./gone.pdf' }] },
      }) + '\n',
    );
    const { app, db } = makeApp({ projectsDir });
    db.insert(sessions)
      .values({ id: 'sm', projectDir: 'p', cwd, title: 'media', lastAt: 300, source: 'web', permissionMode: null })
      .run();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/sm/media' });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([
      { id: 'a1:0:0', kind: 'image', source: 'agent', messageId: 'a1:0', ts: at, path: './shot.png', cwd, disk: 'present' },
      { id: 'a1:0:1', kind: 'pdf', source: 'agent', messageId: 'a1:0', ts: at, path: './gone.pdf', cwd, disk: 'missing' },
    ]);
  });

  it("adds its subagents' media under the Agent call, and images a call wrote, merged by time", async () => {
    const projectsDir = makeTmpDir('media-routes-sub');
    const cwd = makeTmpDir('media-cwd-sub');
    writeFileSync(join(cwd, 'main.png'), 'png');
    writeFileSync(join(cwd, 'sub.png'), 'png');
    const dir = join(projectsDir, 'p');
    mkdirSync(join(dir, 'sw', 'subagents'), { recursive: true });
    const t = (min: number) => `2026-10-13T10:0${min}:00.000Z`;
    const line = (o: object) => JSON.stringify(o) + '\n';
    writeFileSync(
      join(dir, 'sw.jsonl'),
      line({ type: 'user', uuid: 'u1', cwd, timestamp: t(0), message: { role: 'user', content: 'go' } }) +
        line({
          type: 'assistant', uuid: 'a1', cwd, timestamp: t(1),
          message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: { description: 'Check layout', prompt: 'x' } }] },
        }) +
        line({
          type: 'assistant', uuid: 'a2', cwd, timestamp: t(3),
          message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_w', name: 'Write', input: { file_path: join(cwd, 'main.png'), content: 'x' } }] },
        }),
    );
    writeFileSync(join(dir, 'sw', 'subagents', 'agent-1.meta.json'), JSON.stringify({ toolUseId: 'toolu_agent', description: 'Check layout' }));
    writeFileSync(
      join(dir, 'sw', 'subagents', 'agent-1.jsonl'),
      line({
        type: 'assistant', uuid: 's1', cwd, timestamp: t(2), isSidechain: true,
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: `cp a.png ${cwd}/sub.png` } }] },
      }) +
        line({ type: 'assistant', uuid: 's2', cwd, timestamp: t(4), isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'See ./sub.png' }] } }),
    );
    const { app, db } = makeApp({ projectsDir });
    db.insert(sessions)
      .values({ id: 'sw', projectDir: 'p', cwd, title: 'media', lastAt: 300, source: 'web', permissionMode: null })
      .run();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/sw/media' });
    expect(res.statusCode).toBe(200);
    const subagent = { toolUseId: 'toolu_agent', name: 'Check layout' };
    expect(res.json().items.map((i: Record<string, unknown>) => [i.source, i.path, i.messageId, i.subagent])).toEqual([
      // The subagent's Bash wrote `sub.png` (t2) but its own reply named it (t4) in the same turn: one agent item.
      ['written', join(cwd, 'main.png'), 'a2:0', undefined],
      ['agent', './sub.png', 'a1:0', subagent],
    ]);
  });
});

// Tag clusters: a clump's home moves where the user drops it, per tag,
// persisted (agreed in chat 2026-09-18, extends spec § 2).
describe('tag anchors', () => {
  let app: FastifyInstance;

  beforeEach(() => {
    ({ app } = makeApp());
  });

  it('PATCH /api/tags/:id stores an anchor and GET /api/tags returns it', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/tags/10', payload: { anchor_x: 12.5, anchor_y: -3.25 },
    });
    expect(res.statusCode).toBe(200);
    const tags = (await app.inject({ method: 'GET', url: '/api/tags' })).json().tags;
    const work = tags.find((t: { id: number }) => t.id === 10);
    expect(work.anchor_x).toBe(12.5);
    expect(work.anchor_y).toBe(-3.25);
  });

  it('PATCH /api/tags/:id with null anchors clears them (back to the automatic layout)', async () => {
    await app.inject({
      method: 'PATCH', url: '/api/tags/10', payload: { anchor_x: 1, anchor_y: 2 },
    });
    await app.inject({
      method: 'PATCH', url: '/api/tags/10', payload: { anchor_x: null, anchor_y: null },
    });
    const tags = (await app.inject({ method: 'GET', url: '/api/tags' })).json().tags;
    const work = tags.find((t: { id: number }) => t.id === 10);
    expect(work.anchor_x).toBeNull();
    expect(work.anchor_y).toBeNull();
  });

  it('rejects a non-finite anchor', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/tags/10', payload: { anchor_x: 'far', anchor_y: 0 },
    });
    expect(res.statusCode).toBe(400);
  });

  it('an anchor patch leaves name and hue alone', async () => {
    await app.inject({
      method: 'PATCH', url: '/api/tags/10', payload: { anchor_x: 5, anchor_y: 5 },
    });
    const tags = (await app.inject({ method: 'GET', url: '/api/tags' })).json().tags;
    expect(tags.find((t: { id: number }) => t.id === 10)).toMatchObject({ name: 'work', hue: 210 });
  });
});

// ---------------------------------------------------------------------------
// The composer: command catalog, path completion, attachments
// (spec: 2026-09-20-composer-design § Server)
// ---------------------------------------------------------------------------

describe('GET /api/commands', () => {
  /** Orbital answers `/rewind` itself, so every session lists it (spec 2026-09-29-rewind-design). */
  const REWIND = { name: 'rewind', description: 'Take the conversation back to before one of your messages', source: 'built-in' };
  /** And `/mcp`, which opens the MCP dialog (spec 2026-10-01-mcp-servers-in-the-session-design). */
  const MCP = { name: 'mcp', description: 'Servers for this session', source: 'built-in' };

  /** A command on disk, the flat `~/.claude/commands/<name>.md` shape. */
  function writeCommand(claudeDir: string, name: string, description: string) {
    mkdirSync(join(claudeDir, 'commands'), { recursive: true });
    writeFileSync(join(claudeDir, 'commands', `${name}.md`), `---\ndescription: ${description}\n---\nbody\n`);
  }

  it('400s when neither session nor cwd is given', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/commands' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'missing_params' });
  });

  it('a session with no live query, before any was ever live, gets the filesystem catalog alone', async () => {
    const { app, db, claudeDir } = makeApp();
    const cwd = makeTmpDir('cmd-cwd');
    db.insert(sessions).values({ id: 'sc', projectDir: 'p', cwd, lastAt: 1, source: 'web' }).run();
    writeCommand(claudeDir, 'ship', 'ship it');
    mkdirSync(join(cwd, '.claude', 'commands'), { recursive: true });
    writeFileSync(join(cwd, '.claude', 'commands', 'deploy.md'), '---\ndescription: deploy\n---\n');

    const res = await app.inject({ method: 'GET', url: '/api/commands?session=sc' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      commands: [
        { name: 'deploy', description: 'deploy', source: 'project' },
        MCP, REWIND,
        { name: 'ship', description: 'ship it', source: 'user' },
      ],
    });
  });

  it('with a live query the SDK list is the truth; the scan only attributes source', async () => {
    const { app, db, runner, claudeDir } = makeApp();
    const cwd = makeTmpDir('cmd-cwd');
    db.insert(sessions).values({ id: 'sc', projectDir: 'p', cwd, lastAt: 1, source: 'web' }).run();
    writeCommand(claudeDir, 'ship', 'ship it');
    // On disk but NOT in the SDK list: the CLI would not honour it, so it is
    // not offered.
    writeCommand(claudeDir, 'stale', 'left over');
    runner.commands = async () => [
      { name: 'ship', description: 'ship it' },
      { name: 'clear', description: 'Clear conversation history' },
      { name: 'usage', description: 'Show plan usage', aliases: ['cost'] },
    ];

    const res = await app.inject({ method: 'GET', url: '/api/commands?session=sc' });
    expect(res.json()).toEqual({
      commands: [
        { name: 'clear', description: 'Clear conversation history', source: 'built-in' },
        MCP, REWIND,
        { name: 'ship', description: 'ship it', source: 'user' },
        { name: 'usage', description: 'Show plan usage', source: 'built-in', aliases: ['cost'] },
      ],
    });
  });

  it('remembers the built-ins of a live list for when nothing is live (Orbital restarted)', async () => {
    const { app, db, runner, claudeDir } = makeApp();
    const cwd = makeTmpDir('cmd-cwd');
    db.insert(sessions).values({ id: 'live', projectDir: 'p', cwd, lastAt: 1, source: 'web' }).run();
    db.insert(sessions).values({ id: 'idle', projectDir: 'p', cwd, lastAt: 1, source: 'web' }).run();
    writeCommand(claudeDir, 'ship', 'ship it');
    runner.commands = async (id: string) => (id === 'live'
      ? [
          { name: 'ship', description: 'ship it' },
          { name: 'compact', description: 'Clear history but keep a summary', argumentHint: '<instructions>' },
          // The CLI's own `rewind` must not displace Orbital's.
          { name: 'rewind', description: 'the CLI one' },
        ]
      : null);
    await app.inject({ method: 'GET', url: '/api/commands?session=live' });

    const compact = { name: 'compact', description: 'Clear history but keep a summary', source: 'built-in', argumentHint: '<instructions>' };
    expect(res200(await app.inject({ method: 'GET', url: '/api/commands?session=idle' })).commands).toEqual([
      compact, MCP, REWIND, { name: 'ship', description: 'ship it', source: 'user' },
    ]);
    // The New Session dialog's first prompt starts a query too.
    expect(res200(await app.inject({ method: 'GET', url: `/api/commands?cwd=${encodeURIComponent(cwd)}` })).commands)
      .toEqual([compact, { name: 'ship', description: 'ship it', source: 'user' }]);
  });

  it('a description the CLI leaves empty falls back to the scanned one', async () => {
    const { app, db, runner, claudeDir } = makeApp();
    const cwd = makeTmpDir('cmd-cwd');
    db.insert(sessions).values({ id: 'sc', projectDir: 'p', cwd, lastAt: 1, source: 'web' }).run();
    writeCommand(claudeDir, 'ship', 'ship it');
    runner.commands = async () => [{ name: 'ship', description: '' }];

    expect(res200(await app.inject({ method: 'GET', url: '/api/commands?session=sc' })).commands)
      .toEqual([MCP, REWIND, { name: 'ship', description: 'ship it', source: 'user' }]);
  });

  it('carries an argument hint through when the CLI gives one', async () => {
    const { app, db, runner } = makeApp();
    db.insert(sessions).values({ id: 'sc', projectDir: 'p', cwd: '/w', lastAt: 1, source: 'web' }).run();
    runner.commands = async () => [
      { name: 'add-dir', description: 'Add a directory', argumentHint: '<path>' },
    ];

    expect(res200(await app.inject({ method: 'GET', url: '/api/commands?session=sc' })).commands)
      .toEqual([
        { name: 'add-dir', description: 'Add a directory', source: 'built-in', argumentHint: '<path>' },
        MCP, REWIND,
      ]);
  });

  it('?cwd= answers for the dialog, which has no session yet, and expands ~', async () => {
    const { app, claudeDir } = makeApp();
    const cwd = makeHomeDir('cmd-test');
    writeCommand(claudeDir, 'ship', 'ship it');
    mkdirSync(join(cwd, '.claude', 'commands'), { recursive: true });
    writeFileSync(join(cwd, '.claude', 'commands', 'deploy.md'), '');

    const res = await app.inject({
      method: 'GET', url: `/api/commands?cwd=${encodeURIComponent(`~/${basename(cwd)}`)}`,
    });
    expect(res.json().commands.map((c: any) => `${c.source}/${c.name}`)).toEqual([
      'project/deploy', 'user/ship',
    ]);
  });

  it('404s an unknown session', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/commands?session=nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });
});

describe('GET /api/commands/content', () => {
  function writeSkill(root: string, name: string, text: string) {
    mkdirSync(join(root, 'skills', name), { recursive: true });
    writeFileSync(join(root, 'skills', name, 'SKILL.md'), text);
  }

  it("serves a session's project skill: header fields plus the body without frontmatter", async () => {
    const { app, db } = makeApp();
    const cwd = makeTmpDir('cmd-cwd');
    db.insert(sessions).values({ id: 'sc', projectDir: 'p', cwd, lastAt: 1, source: 'web' }).run();
    writeSkill(join(cwd, '.claude'), 'deploy', '---\ndescription: ship to prod\n---\n\n# Deploy\nsteps\n');

    const res = await app.inject({ method: 'GET', url: '/api/commands/content?session=sc&name=deploy' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      name: 'deploy',
      source: 'project',
      path: join(cwd, '.claude', 'skills', 'deploy', 'SKILL.md'),
      description: 'ship to prod',
      body: '# Deploy\nsteps\n',
    });
  });

  it('resolves a user skill from a bare cwd, and accepts the name with its slash', async () => {
    const { app, claudeDir } = makeApp();
    writeSkill(claudeDir, 'ask', '---\ndescription: answer only\n---\nbody\n');

    const res = await app.inject({ method: 'GET', url: '/api/commands/content?cwd=/tmp&name=%2Fask' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'ask', source: 'user', body: 'body\n' });
  });

  it('404s a name the catalog does not list — a built-in, or a path', async () => {
    const { app, claudeDir } = makeApp();
    writeFileSync(join(claudeDir, 'settings.json'), '{}');
    for (const name of ['compact', '../settings.json', encodeURIComponent(join(claudeDir, 'settings.json'))]) {
      const res = await app.inject({ method: 'GET', url: `/api/commands/content?cwd=/tmp&name=${name}` });
      expect(res.statusCode).toBe(404);
    }
  });

  it('400s without a name', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/commands/content?cwd=/tmp' });
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /api/files/complete', () => {
  let app: FastifyInstance;
  let cwd: string;

  beforeEach(() => {
    const result = makeApp();
    app = result.app;
    cwd = makeTmpDir('complete');
    result.db
      .insert(sessions)
      .values({ id: 'sf', projectDir: 'p', cwd, title: 'completion', lastAt: 1, source: 'web' })
      .run();
  });

  const complete = (query: string) =>
    app.inject({ method: 'GET', url: `/api/files/complete?${query}` });

  const names = async (query: string) => (await complete(query)).json().entries.map((e: any) => e.name);

  it('400s when neither session nor cwd is given', async () => {
    const res = await complete('prefix=s');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'missing_params' });
  });

  it('lists the project root for an empty prefix, directories first then files', async () => {
    mkdirSync(join(cwd, 'src'));
    mkdirSync(join(cwd, 'assets'));
    writeFileSync(join(cwd, 'README.md'), 'hi');
    writeFileSync(join(cwd, 'app.ts'), 'x');

    const res = await complete('session=sf&prefix=');
    expect(res.statusCode).toBe(200);
    // Alphabetical is locale-alphabetical, so `app.ts` sorts before
    // `README.md` rather than after every capital letter.
    expect(res.json().entries).toEqual([
      { name: 'assets', dir: true },
      { name: 'src', dir: true },
      { name: 'app.ts', dir: false, size: 1 },
      { name: 'README.md', dir: false, size: 2 },
    ]);
  });

  it('splits the prefix into directory and base, matching on the base', async () => {
    mkdirSync(join(cwd, 'src'));
    writeFileSync(join(cwd, 'src', 'composer.tsx'), 'x');
    writeFileSync(join(cwd, 'src', 'compare.ts'), 'x');
    writeFileSync(join(cwd, 'src', 'other.ts'), 'x');

    expect(await names('session=sf&prefix=src/comp')).toEqual(['compare.ts', 'composer.tsx']);
    // A trailing slash is "everything in here".
    expect(await names('session=sf&prefix=src/')).toEqual(['compare.ts', 'composer.tsx', 'other.ts']);
  });

  it('hides dotfiles unless the base starts with a dot', async () => {
    writeFileSync(join(cwd, '.env'), 'x');
    mkdirSync(join(cwd, '.claude'));
    writeFileSync(join(cwd, 'visible.txt'), 'x');

    expect(await names('session=sf&prefix=')).toEqual(['visible.txt']);
    expect(await names('session=sf&prefix=.')).toEqual(['.claude', '.env']);
    expect(await names('session=sf&prefix=.e')).toEqual(['.env']);
  });

  it('caps the list at FILE_COMPLETE_MAX', async () => {
    for (let i = 0; i < FILE_COMPLETE_MAX + 10; i++) {
      writeFileSync(join(cwd, `f${String(i).padStart(3, '0')}.txt`), 'x');
    }
    const entries = (await complete('session=sf&prefix=f')).json().entries;
    expect(entries).toHaveLength(FILE_COMPLETE_MAX);
    // The cap takes the first of the sorted list, not an arbitrary slice.
    expect(entries[0].name).toBe('f000.txt');
  });

  it('a directory outside the sandbox is empty, never an error', async () => {
    const outside = makeTmpDir('outside');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    for (const prefix of [join(outside, 'sec'), `../${basename(outside)}/sec`]) {
      const res = await complete(`session=sf&prefix=${encodeURIComponent(prefix)}`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ entries: [] });
    }
  });

  it('a missing directory is empty, never an error', async () => {
    const res = await complete('session=sf&prefix=ghost/a');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ entries: [] });
  });

  it('a symlink out of the sandbox is empty — realpath decides', async () => {
    const outside = makeTmpDir('outside');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(outside, join(cwd, 'innocent'));
    expect((await complete('session=sf&prefix=innocent/')).json()).toEqual({ entries: [] });
  });

  it('404s an unknown session', async () => {
    const res = await complete('session=nope&prefix=a');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('?cwd= answers for the dialog', async () => {
    mkdirSync(join(cwd, 'src'));
    const res = await complete(`cwd=${encodeURIComponent(cwd)}&prefix=s`);
    expect(res.json().entries).toEqual([{ name: 'src', dir: true }]);
  });
});

describe('POST /api/sessions/:id/attachments', () => {
  /** A real PNG header, so what comes back is what the store would serve. */
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    (() => {
      const ihdr = Buffer.alloc(25);
      ihdr.writeUInt32BE(13, 0);
      ihdr.write('IHDR', 4);
      ihdr.writeUInt32BE(320, 8);
      ihdr.writeUInt32BE(200, 12);
      return ihdr;
    })(),
  ]);

  /** One multipart body with one file part, built by hand — this is the wire
   * shape the browser's FormData produces. */
  function multipartBody(
    filename: string,
    contentType: string,
    bytes: Buffer,
  ): { payload: Buffer; headers: Record<string, string> } {
    const boundary = '----orbitaltestboundary';
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    return {
      payload: Buffer.concat([head, bytes, tail]),
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    };
  }

  const upload = (app: FastifyInstance, id: string, filename: string, type: string, bytes: Buffer) => {
    const { payload, headers } = multipartBody(filename, type, bytes);
    return app.inject({ method: 'POST', url: `/api/sessions/${id}/attachments`, payload, headers });
  };

  it('201s with the ImageRefEntry, and the bytes are readable back out of the store', async () => {
    const { app, imageStore } = makeApp();
    const res = await upload(app, 's1', 'capture.png', 'image/png', png);
    expect(res.statusCode).toBe(201);
    const entry = res.json();
    expect(entry).toMatchObject({ w: 320, h: 200, bytes: png.length });
    expect(entry.ref).toMatch(/^[a-f0-9]{64}\.png$/);
    expect(imageStore.read(entry.ref)).toEqual({
      mediaType: 'image/png', base64: png.toString('base64'),
    });
  });

  it('stores a non-image in the file store under its own name, and answers its path', async () => {
    const { app, filesDir } = makeApp();
    const xlsx = Buffer.from('PK\x03\x04 not really a workbook');
    const res = await upload(app, 's1', 'report.xlsx', 'application/vnd.ms-excel', xlsx);
    expect(res.statusCode).toBe(201);
    const entry = res.json();
    expect(entry).toMatchObject({ kind: 'file', name: 'report.xlsx', bytes: xlsx.length });
    expect(entry.path.startsWith(filesDir)).toBe(true);
    expect(entry.path).toMatch(/\/[a-f0-9]{64}\/report\.xlsx$/);
    expect(readFileSync(entry.path)).toEqual(xlsx);
  });

  it('sends an image too big for an image block to the file store instead', async () => {
    const { app } = makeApp();
    const big = Buffer.concat([png, Buffer.alloc(ATTACHMENT_MAX_BYTES)]);
    const res = await upload(app, 's1', 'huge.png', 'image/png', big);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: 'file', name: 'huge.png', bytes: big.length });
  });

  it('413s past FILE_ATTACHMENT_MAX_BYTES, saying the size is not the whole file', async () => {
    const { app } = makeApp();
    const res = await upload(
      app, 's1', 'dump.bin', 'application/octet-stream',
      Buffer.alloc(FILE_ATTACHMENT_MAX_BYTES + 10),
    );
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ error: 'too_large', truncated: true });
  });

  it('404s an unknown session', async () => {
    const { app } = makeApp();
    const res = await upload(app, 'does-not-exist', 'capture.png', 'image/png', png);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('400s a request with no file part at all', async () => {
    const { app } = makeApp();
    const boundary = '----orbitaltestboundary';
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s1/attachments',
      payload: Buffer.from(`--${boundary}--\r\n`),
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'missing_file' });
  });

  /**
   * The sessionless door the New Session dialog uploads through: the same
   * handler one route up, minus a lookup that never guarded anything (the store
   * is content-addressed and global — see the route's own comment).
   */
  describe('POST /api/attachments — before a session exists', () => {
    const uploadSessionless = (
      app: FastifyInstance,
      filename: string,
      type: string,
      bytes: Buffer,
    ) => {
      const { payload, headers } = multipartBody(filename, type, bytes);
      return app.inject({ method: 'POST', url: '/api/attachments', payload, headers });
    };

    it('201s with the same ImageRefEntry, with no session in sight', async () => {
      const { app, imageStore } = makeApp();
      const res = await uploadSessionless(app, 'flamegraph.png', 'image/png', png);
      expect(res.statusCode).toBe(201);
      const entry = res.json();
      expect(entry).toMatchObject({ w: 320, h: 200, bytes: png.length });
      expect(entry.ref).toMatch(/^[a-f0-9]{64}\.png$/);
      expect(imageStore.read(entry.ref)).toEqual({
        mediaType: 'image/png', base64: png.toString('base64'),
      });
    });

    it('takes a non-image into the file store as the scoped route does', async () => {
      const { app } = makeApp();
      const res = await uploadSessionless(app, 'notes.pdf', 'application/pdf', Buffer.from('%PDF-1.4'));
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ kind: 'file', name: 'notes.pdf' });
    });
  });
});

describe('attachments on the send paths', () => {
  const REF = `${'a'.repeat(64)}.png`;

  it('POST /api/sessions/:id/messages hands the refs to the runner', async () => {
    const { app, db, runner, sendCalls } = makeApp();
    db.insert(sessions).values({ id: 'sa', projectDir: 'p', cwd: '/w', lastAt: 1, source: 'web' }).run();
    runner.send = (id: string, text: string, attachments?: string[]) => {
      sendCalls.push({ id, text, attachments });
    };

    const res = await app.inject({
      method: 'POST', url: '/api/sessions/sa/messages',
      payload: { text: 'look', attachments: [REF] },
    });
    expect(res.statusCode).toBe(200);
    expect(sendCalls.at(-1)).toEqual({ id: 'sa', text: 'look', attachments: [REF] });
  });

  it('a revive carries them into start()', async () => {
    const { app, startCalls } = makeApp();
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s2/messages',
      payload: { text: 'wake up', attachments: [REF] },
    });
    expect(res.json()).toMatchObject({ revived: true });
    expect(startCalls.at(-1)).toMatchObject({ resume: 's2', prompt: 'wake up', attachments: [REF] });
  });

  it('POST /api/sessions carries them into the first turn', async () => {
    const { app, startCalls } = makeApp();
    const res = await app.inject({
      method: 'POST', url: '/api/sessions',
      payload: { cwd: '/p', prompt: 'go', permissionMode: 'acceptEdits', attachments: [REF] },
    });
    expect(res.statusCode).toBe(201);
    expect(startCalls.at(-1)).toMatchObject({ attachments: [REF] });
  });

  it('400s a ref that is not one the image store could have written', async () => {
    const { app, db } = makeApp();
    db.insert(sessions).values({ id: 'sa', projectDir: 'p', cwd: '/w', lastAt: 1, source: 'web' }).run();
    const bad = [
      '../../etc/passwd',
      `${'a'.repeat(64)}.svg`,
      'deadbeef.png',
      `${'A'.repeat(64)}.png`,
    ];
    for (const ref of bad) {
      const messages = await app.inject({
        method: 'POST', url: '/api/sessions/sa/messages', payload: { text: 'x', attachments: [ref] },
      });
      expect(messages.statusCode).toBe(400);
      expect(messages.json()).toEqual({ error: 'invalid_attachment' });

      const launch = await app.inject({
        method: 'POST', url: '/api/sessions',
        payload: { cwd: '/p', prompt: 'go', permissionMode: 'plan', attachments: [ref] },
      });
      expect(launch.statusCode).toBe(400);
    }
  });

  it('400s attachments that are not an array of strings', async () => {
    const { app, db } = makeApp();
    db.insert(sessions).values({ id: 'sa', projectDir: 'p', cwd: '/w', lastAt: 1, source: 'web' }).run();
    for (const attachments of ['nope', [1], {}]) {
      const res = await app.inject({
        method: 'POST', url: '/api/sessions/sa/messages', payload: { text: 'x', attachments },
      });
      expect(res.statusCode).toBe(400);
    }
  });
});

// ---------------------------------------------------------------------------
// POST /api/sessions/:id/decision/:decisionId
// (spec: 2026-09-20-interactive-decisions-design)
// ---------------------------------------------------------------------------

describe('the decision endpoint', () => {
  const QUESTION = {
    questions: [
      {
        question: 'Which library should we use?',
        header: 'Library',
        options: [
          { label: 'date-fns', description: 'small' },
          { label: 'luxon', description: 'complete' },
        ],
        multiSelect: false,
      },
      {
        question: 'Ship it behind a flag?',
        header: 'Rollout',
        options: [
          { label: 'Yes', description: 'safer' },
          { label: 'No', description: 'simpler' },
        ],
        multiSelect: false,
      },
    ],
  };
  const ANSWERS = {
    'Which library should we use?': 'luxon',
    'Ship it behind a flag?': 'Yes',
  };

  /** An app whose runner is parked on `QUESTION` for session s1. */
  function makeParkedApp() {
    const made = makeApp();
    const answered: any[] = [];
    made.runner.pendingDecision = (id: string) =>
      id === 's1' ? { id: 'tu-1', kind: 'question', input: QUESTION, createdAt: 1 } : null;
    made.runner.answerDecision = (id: string, decisionId: string, answers: Record<string, string>) => {
      answered.push({ id, decisionId, answers });
      return decisionId === 'tu-1';
    };
    return { ...made, answered };
  }

  const answer = (app: FastifyInstance, url: string, payload: unknown) =>
    app.inject({ method: 'POST', url, payload: payload as any });

  it('answers the parked decision and hands the runner the whole set', async () => {
    const { app, answered } = makeParkedApp();
    const res = await answer(app, '/api/sessions/s1/decision/tu-1', { answers: ANSWERS });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(answered).toEqual([{ id: 's1', decisionId: 'tu-1', answers: ANSWERS }]);
  });

  it('404s a session with nothing parked, known or not', async () => {
    const { app, answered } = makeParkedApp();
    for (const id of ['s2', 'never-heard-of-it']) {
      const res = await answer(app, `/api/sessions/${id}/decision/tu-1`, { answers: ANSWERS });
      expect(res.statusCode).toBe(404);
    }
    expect(answered).toEqual([]);
  });

  it('404s an id that is not the parked one — the loser of two open windows', async () => {
    const { app, answered } = makeParkedApp();
    const res = await answer(app, '/api/sessions/s1/decision/tu-0', { answers: ANSWERS });
    expect(res.statusCode).toBe(404);
    expect(answered).toEqual([]);
  });

  it('400s a body that is not a map of answer strings', async () => {
    const { app, answered } = makeParkedApp();
    for (const payload of [{}, { answers: 'luxon' }, { answers: ['luxon'] }, { answers: { a: 1 } }]) {
      const res = await answer(app, '/api/sessions/s1/decision/tu-1', payload);
      expect(res.statusCode).toBe(400);
    }
    expect(answered).toEqual([]);
  });

  it('400s an answer set that misses a question', async () => {
    const { app, answered } = makeParkedApp();
    const res = await answer(app, '/api/sessions/s1/decision/tu-1', {
      answers: { 'Which library should we use?': 'luxon' },
    });
    expect(res.statusCode).toBe(400);
    // Nothing half-answered reaches the model.
    expect(answered).toEqual([]);
  });

  it('400s a verdict posted at a parked question', async () => {
    // A client one version ahead (or confused) must not be able to approve a
    // question, which would reach the model as an empty answers map.
    const { app, answered } = makeParkedApp();
    const res = await answer(app, '/api/sessions/s1/decision/tu-1', { approved: true });
    expect(res.statusCode).toBe(400);
    expect(answered).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // The other two kinds (spec: 2026-09-23-permission-and-plan-decisions-design)
  // -------------------------------------------------------------------------

  /** An app whose runner is parked on a verdict-shaped decision for s1. */
  function makeVerdictApp(kind: 'permission' | 'plan') {
    const made = makeApp({ controlKey: 'ctl' });
    const answered: any[] = [];
    made.runner.pendingDecision = (id: string) =>
      id === 's1'
        ? { id: 'tu-1', kind, toolName: 'Bash', input: { command: 'ls' }, createdAt: 1 }
        : null;
    made.runner.answerDecision = (id: string, decisionId: string, a: unknown) => {
      answered.push({ id, decisionId, answer: a });
      return decisionId === 'tu-1';
    };
    return { ...made, answered };
  }

  it('refuses a session its own card, and lets another answer for the user', async () => {
    const { app, answered, runner } = makeVerdictApp('permission');
    const from = (caller: string) => app.inject({
      method: 'POST', url: '/api/sessions/s1/decision/tu-1', payload: { approved: true },
      headers: { host: '127.0.0.1', 'x-orbital-control': 'ctl', 'x-orbital-caller': caller },
    });
    expect((await from('s1')).statusCode).toBe(403);
    expect(answered).toEqual([]);
    expect((await from('s2')).statusCode).toBe(200);
    // What only the user answers, no session does.
    const { pendingDecision } = runner;
    runner.pendingDecision = (id: string) => { const p = pendingDecision(id); return p && { ...p, usersOnly: true }; };
    expect((await from('s2')).statusCode).toBe(403);
    expect((await answer(app, '/api/sessions/s1/decision/tu-1', { approved: true })).statusCode).toBe(200);
  });

  for (const kind of ['permission', 'plan'] as const) {
    it(`approves a parked ${kind} decision`, async () => {
      const { app, answered } = makeVerdictApp(kind);
      const res = await answer(app, '/api/sessions/s1/decision/tu-1', { approved: true });
      expect(res.statusCode).toBe(200);
      expect(answered).toEqual([
        { id: 's1', decisionId: 'tu-1', answer: { approved: true } },
      ]);
    });

    it(`declines a parked ${kind} decision with a reason`, async () => {
      const { app, answered } = makeVerdictApp(kind);
      const res = await answer(app, '/api/sessions/s1/decision/tu-1', {
        approved: false,
        message: 'do it the other way',
      });
      expect(res.statusCode).toBe(200);
      expect(answered).toEqual([
        {
          id: 's1',
          decisionId: 'tu-1',
          answer: { approved: false, message: 'do it the other way' },
        },
      ]);
    });

    it(`400s a body that is not a verdict on a ${kind} decision`, async () => {
      const { app, answered } = makeVerdictApp(kind);
      for (const payload of [
        {},
        { answers: { a: 'b' } },
        { approved: 'yes' },
        { approved: true, message: 7 },
      ]) {
        const res = await answer(app, '/api/sessions/s1/decision/tu-1', payload);
        expect(res.statusCode).toBe(400);
      }
      expect(answered).toEqual([]);
    });

    it(`404s a ${kind} verdict for an id that is not the parked one`, async () => {
      const { app, answered } = makeVerdictApp(kind);
      const res = await answer(app, '/api/sessions/s1/decision/tu-0', { approved: true });
      expect(res.statusCode).toBe(404);
      expect(answered).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------
// Retention (spec 2026-09-21-settings-sections-design § 4)
// ---------------------------------------------------------------------------

describe('retention', () => {
  const DAY = 86_400_000;

  function seedAges(db: OrbitalDb) {
    db.delete(sessions).run();
    db.insert(sessions)
      .values([
        { id: 'ancient', projectDir: 'p', lastAt: Date.now() - 400 * DAY },
        { id: 'old', projectDir: 'p', lastAt: Date.now() - 100 * DAY },
        { id: 'fresh', projectDir: 'p', lastAt: Date.now() - DAY },
        { id: 'kept', projectDir: 'p', lastAt: Date.now() - 100 * DAY, pinnedAt: Date.now() },
      ])
      .run();
  }

  it('previews a policy without applying it', async () => {
    const { app, db } = makeApp();
    seedAges(db);

    const res = await app.inject({ url: '/api/sessions/retention-preview?days=30' });
    expect(res.json()).toEqual({ count: 2 }); // ancient + old; `kept` is pinned
    // A preview must not be a delete.
    expect(db.select().from(sessions).all()).toHaveLength(4);

    expect((await app.inject({ url: '/api/sessions/retention-preview?days=365' })).json())
      .toEqual({ count: 1 });
    // The off switch previews as nothing, which is what the dialog needs to
    // know not to ask for confirmation.
    expect((await app.inject({ url: '/api/sessions/retention-preview?days=never' })).json())
      .toEqual({ count: 0 });
    expect((await app.inject({ url: '/api/sessions/retention-preview' })).json())
      .toEqual({ count: 0 });
  });

  /**
   * The dialog confirms "this will drop N sessions" and then saves, so the
   * save has to be when it happens. Deferring to the next boot would turn
   * that confirmation into a promise about some later restart.
   */
  it('sweeps on the PATCH that sets it', async () => {
    const { app, db } = makeApp();
    seedAges(db);

    await app.inject({
      method: 'PATCH', url: '/api/settings', payload: { delete_sessions_older_than_days: '30' },
    });

    const left = db.select({ id: sessions.id }).from(sessions).all().map((r) => r.id).sort();
    expect(left).toEqual(['fresh', 'kept']);
    // The value is persisted too, so the boot sweep honours it next time.
    expect(
      db.select({ value: settingsTable.value }).from(settingsTable)
        .where(eq(settingsTable.key, 'delete_sessions_older_than_days')).get()?.value,
    ).toBe('30');
  });

  it('deletes nothing when the setting is turned off again', async () => {
    const { app, db } = makeApp();
    seedAges(db);
    await app.inject({
      method: 'PATCH', url: '/api/settings', payload: { delete_sessions_older_than_days: 'never' },
    });
    expect(db.select().from(sessions).all()).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------
// Stats API: GET /api/stats/overview and GET /api/stats/sessions/:id
// Spec: docs/superpowers/specs/2026-09-20-session-stats-design.md § API
// ---------------------------------------------------------------------------

function insertStatsSession(db: any, row: { id: string } & Partial<Record<string, unknown>>) {
  db.insert(sessions)
    .values({
      projectDir: 'p', cwd: '/w', title: row.id, source: 'terminal', lastAt: Date.now(),
      ...row,
    })
    .run();
}

/** A `session_stats` row with every column zeroed except what the test overrides. */
function insertRollup(db: any, sessionId: string, overrides: Partial<Record<string, unknown>> = {}) {
  db.insert(sessionStats)
    .values({
      sessionId,
      apiMs: 0, localToolMs: 0, mcpMs: 0, subagentMs: 0, turns: 0,
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
      cacheCreation5mTokens: 0, cacheCreation1hTokens: 0, thinkingTokens: 0, subagentTokens: 0,
      subagentUsage: {}, toolCalls: 0, toolErrors: 0, toolBreakdown: {},
      statsVersion: 1,
      ...overrides,
    })
    .run();
}

const DAY_MS = 24 * 60 * 60 * 1000;

describe('GET /api/stats/overview', () => {
  it('defaults to the 7d window and echoes the applied filters', async () => {
    const { app, db } = makeApp();
    insertStatsSession(db, {
      id: 'a', projectDir: 'proj', resolvedModel: 'claude-sonnet-5', lastAt: Date.now() - 1000,
    });
    insertRollup(db, 'a');
    const res = await app.inject({ method: 'GET', url: '/api/stats/overview' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.filters).toEqual({ window: '7d', project: null, model: null, provider: null });
    expect(body.sessionCount).toBe(1);
    expect(body.totals.sessionCount).toBe(1);
    // A same-length previous window exists for every window but 'all'.
    expect(body.previousTotals).not.toBeNull();
    expect(typeof body.costDeltaPct).toBe('number');
    expect(body).not.toHaveProperty('findings');
  });

  it('400s an invalid window value rather than silently defaulting', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/stats/overview?window=9d' });
    expect(res.statusCode).toBe(400);
  });

  it('filters by window, project and model — each excludes non-matching rows from every panel', async () => {
    const { app, db } = makeApp();
    const now = Date.now();
    insertStatsSession(db, { id: 'in', projectDir: 'proj-a', resolvedModel: 'claude-sonnet-5', lastAt: now - 1000 });
    insertRollup(db, 'in');
    // Outside the 7d window.
    insertStatsSession(db, { id: 'old', projectDir: 'proj-a', resolvedModel: 'claude-sonnet-5', lastAt: now - 8 * DAY_MS });
    insertRollup(db, 'old');
    insertStatsSession(db, { id: 'otherProject', projectDir: 'proj-b', resolvedModel: 'claude-sonnet-5', lastAt: now - 1000 });
    insertRollup(db, 'otherProject');
    insertStatsSession(db, { id: 'otherModel', projectDir: 'proj-a', resolvedModel: 'claude-haiku-4-5', lastAt: now - 1000 });
    insertRollup(db, 'otherModel');

    const all = await app.inject({ method: 'GET', url: '/api/stats/overview?window=7d' });
    expect(all.json().sessionCount).toBe(3); // every session but 'old'

    const byProject = await app.inject({ method: 'GET', url: '/api/stats/overview?window=7d&project=proj-a' });
    expect(byProject.json().sessionCount).toBe(2); // 'in' and 'otherModel'

    const byModel = await app.inject({ method: 'GET', url: '/api/stats/overview?window=7d&model=claude-sonnet-5' });
    expect(byModel.json().sessionCount).toBe(2); // 'in' and 'otherProject'

    const byBoth = await app.inject({
      method: 'GET', url: '/api/stats/overview?window=7d&project=proj-a&model=claude-sonnet-5',
    });
    expect(byBoth.json().sessionCount).toBe(1); // 'in' only
  });

  it('derives cost from the shipped pricing table and computes the prev-window delta; "all" has none', async () => {
    const { app, db } = makeApp();
    const now = Date.now();
    // Current 7d window: two Sonnet sessions, 1,000,000 uncached input tokens
    // each — SONNET_CURRENT.input is $2/million, so $2.00 apiece.
    insertStatsSession(db, { id: 'cur1', resolvedModel: 'claude-sonnet-5', lastAt: now - DAY_MS });
    insertRollup(db, 'cur1', { inputTokens: 1_000_000 });
    insertStatsSession(db, { id: 'cur2', resolvedModel: 'claude-sonnet-5', lastAt: now - 2 * DAY_MS });
    insertRollup(db, 'cur2', { inputTokens: 1_000_000 });
    // Previous 7d window (7-14 days back): one session, 500,000 tokens -> $1.00.
    insertStatsSession(db, { id: 'prev1', resolvedModel: 'claude-sonnet-5', lastAt: now - 10 * DAY_MS });
    insertRollup(db, 'prev1', { inputTokens: 500_000 });

    const res = await app.inject({ method: 'GET', url: '/api/stats/overview?window=7d' });
    const body = res.json();
    expect(body.totals.costTotal).toBeCloseTo(4.0, 6);
    expect(body.previousTotals.costTotal).toBeCloseTo(1.0, 6);
    expect(body.costDeltaPct).toBeCloseTo(300, 6); // (4 - 1) / 1 * 100

    const allRes = await app.inject({ method: 'GET', url: '/api/stats/overview?window=all' });
    const allBody = allRes.json();
    expect(allBody.previousTotals).toBeNull();
    expect(allBody.costDeltaPct).toBeNull();
    expect(allBody.sessionCount).toBe(3); // every session, regardless of window
  });
});

describe('GET /api/stats/sessions/:id', () => {
  it('404s for an unknown session', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/stats/sessions/nope' });
    expect(res.statusCode).toBe(404);
  });

  it('returns the stored rollup, a costOf breakdown and session meta', async () => {
    const { app, db } = makeApp();
    insertStatsSession(db, {
      id: 'sX', title: 'session x', projectDir: 'proj', cwd: '/w/x',
      model: 'sonnet', resolvedModel: 'claude-sonnet-5', firstAt: 1000, lastAt: 5000,
    });
    insertRollup(db, 'sX', {
      inputTokens: 1_000_000, turns: 4,
      subagentUsage: {
        'claude-haiku-4-5': {
          input: 1_000_000, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation5m: 0, cacheCreation1h: 0,
        },
      },
    });

    const res = await app.inject({ method: 'GET', url: '/api/stats/sessions/sX' });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.session).toMatchObject({
      id: 'sX', title: 'session x', projectDir: 'proj', model: 'sonnet',
      resolvedModel: 'claude-sonnet-5', firstAt: 1000, lastAt: 5000, turns: 4,
    });
    // Sonnet input is $2/million, 1,000,000 uncached input tokens.
    expect(body.cost.uncachedInput).toBeCloseTo(2.0, 6);
    expect(body.cost.mainTotal).toBeCloseTo(2.0, 6);
    // Subagent priced at Haiku's own rate ($1/million), not Sonnet's (Ruling 11).
    expect(body.cost.subagentTotal).toBeCloseTo(1.0, 6);
    expect(body.cost.total).toBeCloseTo(3.0, 6);

    expect(body).not.toHaveProperty('findings');
    expect(body.rollup.inputTokens).toBe(1_000_000);
  });

  it('a session with no session_stats row yet answers with an empty rollup, not a 404', async () => {
    const { app, db } = makeApp();
    insertStatsSession(db, { id: 'fresh', title: '', projectDir: '', lastAt: Date.now() });
    const res = await app.inject({ method: 'GET', url: '/api/stats/sessions/fresh' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.rollup.turns).toBe(0);
    expect(body.cost.total).toBe(0);
    expect(body).toMatchObject({ messages: [], subagents: [], offMessageCost: 0 });
  });

  /** A one-turn transcript on disk for `sY`, so a `?timeline=1` read has something to recompute. */
  function makeTranscriptApp() {
    const dir = makeTmpDir('stats-projects');
    const pdir = join(dir, 'proj');
    mkdirSync(pdir, { recursive: true });
    const sessionId = 'sY';
    const T0 = Date.parse('2026-09-20T10:00:00.000Z');
    const lines = [
      { type: 'user', uuid: 'h1', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: 'go' } },
      {
        type: 'assistant', uuid: 'a1', timestamp: new Date(T0 + 500).toISOString(), requestId: 'req-1',
        message: {
          role: 'assistant', model: 'claude-sonnet-5',
          content: [{ type: 'text', text: 'ok' }],
          usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      },
    ];
    writeFileSync(join(pdir, `${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'));

    const { app, db } = makeApp({ projectsDir: dir });
    insertStatsSession(db, { id: sessionId, projectDir: 'proj', resolvedModel: 'claude-sonnet-5', lastAt: T0 + 500 });
    insertRollup(db, sessionId, { turns: 1 });
    return { app, sessionId };
  }

  it('reads the transcript on demand and groups its turns under the prompt when ?timeline=1', async () => {
    const { app, sessionId } = makeTranscriptApp();

    const res = await app.inject({ method: 'GET', url: `/api/stats/sessions/${sessionId}?timeline=1` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).not.toHaveProperty('turns');
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]).toMatchObject({ uuid: 'h1', kind: 'prompt', text: 'go', contextTokens: 10 });
    // The turn's uuid is its key in the list, so it has to survive the wire.
    expect(body.messages[0].turns[0]).toMatchObject({ requestId: 'req-1', uuid: 'a1' });
    expect(body.messages[0].cost).toBeGreaterThan(0);
    expect(body.messages[0].cost).toBeCloseTo(body.messages[0].turns[0].cost, 12);
  });

  it('sends the messages without their turns when ?timeline=summary', async () => {
    const { app, sessionId } = makeTranscriptApp();

    const body = (await app.inject({ method: 'GET', url: `/api/stats/sessions/${sessionId}?timeline=summary` })).json();
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]).toMatchObject({ uuid: 'h1', text: 'go', turns: [] });
    // Priced by the same pass: the step tree is left off the wire, not out of the sum.
    expect(body.messages[0].cost).toBeGreaterThan(0);
  });

  it('matches a sidechain to its Agent call through the meta file, nested agents rolled up, the rest off-message', async () => {
    const dir = makeTmpDir('stats-subagents');
    const pdir = join(dir, 'proj');
    const subdir = join(pdir, 'sA', 'subagents');
    mkdirSync(subdir, { recursive: true });
    const T0 = Date.parse('2026-09-20T10:00:00.000Z');
    const ts = (ms: number) => new Date(T0 + ms).toISOString();
    const million = { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const jsonl = (lines: unknown[]) => lines.map((l) => JSON.stringify(l)).join('\n');
    writeFileSync(join(pdir, 'sA.jsonl'), jsonl([
      { type: 'user', uuid: 'h1', timestamp: ts(0), message: { role: 'user', content: 'look around' } },
      {
        type: 'assistant', uuid: 'a1', parentUuid: 'h1', timestamp: ts(100), requestId: 'r1',
        message: {
          role: 'assistant', model: 'claude-sonnet-5', usage: million,
          content: [{ type: 'tool_use', id: 'tu-agent', name: 'Agent', input: { description: 'Explore the repo', subagent_type: 'Explore' } }],
        },
      },
      {
        type: 'user', uuid: 'res1', parentUuid: 'a1', timestamp: ts(5_100),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-agent', content: 'done' }] },
      },
    ]));
    const sidechain = (agentId: string, requestId: string, content: unknown[] = [{ type: 'text', text: 'ok' }]) => ({
      type: 'assistant', isSidechain: true, agentId, requestId, timestamp: ts(200),
      message: { role: 'assistant', model: 'claude-haiku-4-5', usage: million, content },
    });
    // The top-level agent, which dispatches a nested one from its own sidechain.
    writeFileSync(join(subdir, 'agent-top.jsonl'), jsonl([
      sidechain('top', 'sr1', [{ type: 'tool_use', id: 'tu-nested', name: 'Agent', input: { description: 'deeper' } }]),
    ]));
    writeFileSync(join(subdir, 'agent-top.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Explore the repo', toolUseId: 'tu-agent', spawnDepth: 1 }));
    // Nested: no parentAgentId, found through the sidechain that holds its call.
    writeFileSync(join(subdir, 'agent-nested.jsonl'), jsonl([sidechain('nested', 'sr2')]));
    writeFileSync(join(subdir, 'agent-nested.meta.json'), JSON.stringify({ agentType: 'general-purpose', toolUseId: 'tu-nested', spawnDepth: 2 }));
    // A run whose call is nowhere on the live branch.
    writeFileSync(join(subdir, 'agent-stray.jsonl'), jsonl([sidechain('stray', 'sr3')]));
    writeFileSync(join(subdir, 'agent-stray.meta.json'), JSON.stringify({ toolUseId: 'tu-gone' }));

    const { app, db } = makeApp({ projectsDir: dir });
    insertStatsSession(db, { id: 'sA', projectDir: 'proj', resolvedModel: 'claude-sonnet-5', lastAt: T0 + 5_100 });
    insertRollup(db, 'sA');

    const body = (await app.inject({ method: 'GET', url: '/api/stats/sessions/sA?timeline=1' })).json();
    const haiku = MODEL_PRICING['claude-haiku-'].input;
    const sonnet = MODEL_PRICING['claude-sonnet-'].input;
    expect(body.subagents).toEqual([
      { useId: 'tu-agent', description: 'Explore the repo', agentType: 'Explore', ms: 5_000, cost: expect.any(Number) },
    ]);
    expect(body.subagents[0].cost).toBeCloseTo(2 * haiku, 9);
    expect(body.messages[0].cost).toBeCloseTo(sonnet + 2 * haiku, 9);
    expect(body.messages[0].turns[0].tools[0]).toMatchObject({ name: 'Agent', label: 'Explore the repo' });
    expect(body.offMessageCost).toBeCloseTo(haiku, 9);
  });

  it('omits the timeline without the flag, so the readout row never pays for the reparse', async () => {
    const { app, sessionId } = makeTranscriptApp();

    // The transcript is on disk and would parse to one turn — but the row that
    // reads on every `stats` event never draws the waterfall, so the default
    // read must not recompute it (ADR
    // `the-stats-row-reads-when-the-stats-are-written`, "What remains").
    const res = await app.inject({ method: 'GET', url: `/api/stats/sessions/${sessionId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().messages).toEqual([]);
  });

  it('a session that never got a transcript file answers with an empty timeline, not a 500', async () => {
    const { app, db } = makeApp();
    insertStatsSession(db, { id: 'noFile', projectDir: 'proj', lastAt: Date.now() });
    insertRollup(db, 'noFile');
    // With the flag on, so the missing file exercises the graceful catch, not
    // the "row did not ask for a timeline" path.
    const res = await app.inject({ method: 'GET', url: '/api/stats/sessions/noFile?timeline=1' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ messages: [], subagents: [], offMessageCost: 0 });
  });
});

describe('stats API — human wait', () => {
  const buckets = () => new Array(HIST_BUCKET_COUNT).fill(0);
  const stat = (calls: number, ms: number) => ({ calls, errors: 0, ms, resultChars: 0, buckets: buckets() });

  it("reads permissionTimed off the session's source, and counts permissions in timed sessions only", async () => {
    const { app, db } = makeApp();
    const lastAt = Date.now() - 1000;
    insertStatsSession(db, { id: 'orb', source: 'web', lastAt });
    insertRollup(db, 'orb', { humanWaitMs: 700, permissionBreakdown: { Bash: stat(2, 700) } });
    insertStatsSession(db, { id: 'term', source: 'terminal', lastAt });
    insertRollup(db, 'term', { humanWaitMs: 50, humanBreakdown: { AskUserQuestion: stat(1, 50) } });

    const overview = (await app.inject({ method: 'GET', url: '/api/stats/overview' })).json();
    expect(overview.totals).toMatchObject({
      humanWaitMs: 750, questionCount: 1, permissionCount: 2, timedSessionCount: 1,
    });
    expect(overview.toolLeaderboard.human.map((r: { tool: string }) => r.tool)).toEqual(['AskUserQuestion', 'permission']);

    const orb = (await app.inject({ method: 'GET', url: '/api/stats/sessions/orb' })).json();
    const term = (await app.inject({ method: 'GET', url: '/api/stats/sessions/term' })).json();
    expect(orb.rollup).toMatchObject({ permissionTimed: true, humanWaitMs: 700 });
    expect(term.rollup.permissionTimed).toBe(false);
  });

  it("cuts a recorded wait out of the drilldown's timeline", async () => {
    const dir = makeTmpDir('stats-wait');
    mkdirSync(join(dir, 'proj'), { recursive: true });
    const T0 = Date.parse('2026-09-20T10:00:00.000Z');
    const lines = [
      {
        type: 'assistant', uuid: 'a1', timestamp: new Date(T0).toISOString(), requestId: 'req-1',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-bash', name: 'Bash', input: {} }] },
      },
      {
        type: 'user', uuid: 'r1', parentUuid: 'a1', timestamp: new Date(T0 + 10_000).toISOString(),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-bash', content: 'ok' }] },
      },
    ];
    writeFileSync(join(dir, 'proj', 'sW.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
    const { app, db } = makeApp({ projectsDir: dir });
    insertStatsSession(db, { id: 'sW', projectDir: 'proj', source: 'web', lastAt: T0 + 10_000 });
    recordPermissionWait(db, 'sW', {
      toolUseId: 'tu-bash', agentToolUseId: null, toolName: 'Bash',
      shownAt: T0 + 1_000, answeredAt: T0 + 7_000, outcome: 'allowed',
    });

    const body = (await app.inject({ method: 'GET', url: '/api/stats/sessions/sW?timeline=1' })).json();
    expect(body.messages[0].turns[0].tools[0]).toMatchObject({ name: 'Bash', ms: 4_000, waitMs: 6_000 });
  });
});

describe('GET /api/sessions/:id/ide/open-files', () => {
  /**
   * An editor open on one directory. The socket is the one part of the bridge
   * a test cannot own, so it is injected; `ideStore.test.ts` covers the store
   * itself, and these tests cover what the route does with its answers.
   */
  function ideOn(workspace: string, answer: string | null) {
    const claudeDir = makeTmpDir('ide-route');
    mkdirSync(join(claudeDir, 'ide'), { recursive: true });
    writeFileSync(
      join(claudeDir, 'ide', '60108.lock'),
      JSON.stringify({ workspaceFolders: [workspace], ideName: 'WebStorm', authToken: 't' }),
    );
    const connection = Object.assign(new EventEmitter(), {
      hasTool: () => answer !== null,
      callTool: async () => answer,
      callToolContent: async () => (answer === null ? null : [{ type: 'text', text: answer }]),
      close: () => {},
    });
    const ide = new IdeStore({ claudeDir, watch: false, connect: () => connection });
    ide.start();
    connection.emit('ready', []);
    return ide;
  }

  it('lists the editor tabs that lie inside the session cwd', async () => {
    const { app } = makeApp({ ide: ideOn('/w/x', '/w/x/src/a.ts\n/w/y/b.ts\n') });
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/ide/open-files' });
    expect(res.statusCode).toBe(200);
    expect(res.json().files).toEqual(['/w/x/src/a.ts']);
  });

  it('404s for a session the editor does not have open, and for an unknown id', async () => {
    const { app } = makeApp({ ide: ideOn('/w/x', '/w/x/src/a.ts') });
    // s2 sits in /w/y, which this editor does not have open.
    const other = await app.inject({ method: 'GET', url: '/api/sessions/s2/ide/open-files' });
    expect(other.statusCode).toBe(404);
    const unknown = await app.inject({ method: 'GET', url: '/api/sessions/nope/ide/open-files' });
    expect(unknown.statusCode).toBe(404);
  });

  it('404s when the editor has no such tool, and when there is no editor at all', async () => {
    const { app: noTool } = makeApp({ ide: ideOn('/w/x', null) });
    expect(
      (await noTool.inject({ method: 'GET', url: '/api/sessions/s1/ide/open-files' })).statusCode,
    ).toBe(404);
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/ide/open-files' });
    expect(res.statusCode).toBe(404);
  });

  // The two routes that talk back (spec § Talking back to the editor). Both
  // answer 404 for every kind of "no editor", which is the one thing the
  // caller has to handle.

  it('opens a path in the editor, and 204s because nothing came back', async () => {
    const { app } = makeApp({ ide: ideOn('/w/x', 'ok') });
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions/s1/ide/open-file',
      payload: { path: '/w/x/src/a.ts', line: 88 },
    });
    expect(res.statusCode).toBe(204);
  });

  it('refuses to open a path outside the session cwd', async () => {
    const { app } = makeApp({ ide: ideOn('/w/x', 'ok') });
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions/s1/ide/open-file',
      payload: { path: '/w/y/secret.ts' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('sends the file to the editor an id names, and refuses an id that is not one', async () => {
    const { app } = makeApp({ ide: ideOn('/w/x', 'ok') });
    const open = (editor: unknown) => app.inject({
      method: 'POST', url: '/api/sessions/s1/ide/open-file', payload: { path: '/w/x/src/a.ts', editor },
    });
    expect((await open('60108')).statusCode).toBe(204);
    expect((await open('1')).statusCode).toBe(404);
    expect((await open(60108)).statusCode).toBe(400);
    expect((await open('')).statusCode).toBe(400);
    const shape = await app.inject({ method: 'GET', url: '/api/sessions/s1' });
    expect(shape.json().session.ides).toEqual([{ id: '60108', ideName: 'WebStorm', workspaceRoot: '/w/x' }]);
  });

  it('400s a request with no path, and 404s one with no editor', async () => {
    const { app } = makeApp({ ide: ideOn('/w/x', 'ok') });
    const noPath = await app.inject({
      method: 'POST', url: '/api/sessions/s1/ide/open-file', payload: {},
    });
    expect(noPath.statusCode).toBe(400);
    const { app: bare } = makeApp();
    const noEditor = await bare.inject({
      method: 'POST',
      url: '/api/sessions/s1/ide/open-file',
      payload: { path: '/w/x/src/a.ts' },
    });
    expect(noEditor.statusCode).toBe(404);
  });

  it('answers the editor’s findings, filtered to the session cwd', async () => {
    const answer = JSON.stringify([
      { uri: 'file:///w/x/src/a.ts', diagnostics: [{ message: 'boom', severity: 'Error' }] },
      { uri: 'file:///w/y/b.ts', diagnostics: [{ message: 'not ours', severity: 'Error' }] },
    ]);
    const { app } = makeApp({ ide: ideOn('/w/x', answer) });
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/ide/diagnostics' });
    expect(res.statusCode).toBe(200);
    expect(res.json().diagnostics).toEqual([
      { filePath: '/w/x/src/a.ts', line: 1, severity: 'error', message: 'boom', source: null },
    ]);
  });

  it('404s diagnostics with no editor, and for an unknown session', async () => {
    const { app } = makeApp();
    expect(
      (await app.inject({ method: 'GET', url: '/api/sessions/s1/ide/diagnostics' })).statusCode,
    ).toBe(404);
    const { app: withIde } = makeApp({ ide: ideOn('/w/x', '[]') });
    expect(
      (await withIde.inject({ method: 'GET', url: '/api/sessions/nope/ide/diagnostics' }))
        .statusCode,
    ).toBe(404);
  });
});

describe('walkthrough routes', () => {
  const line = (o: unknown) => JSON.stringify(o) + '\n';
  const transcript =
    line({ type: 'user', uuid: 'u1', timestamp: '2026-09-09T14:00:00.000Z', message: { role: 'user', content: 'add margin' } }) +
    line({ type: 'assistant', uuid: 'a1', timestamp: '2026-09-09T14:00:05.000Z', message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'Adding a margin.' }, { type: 'tool_use', id: 'toolu_E1', name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'x', new_string: 'y' } }] } }) +
    line({ type: 'user', uuid: 'u2', timestamp: '2026-09-09T14:00:06.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_E1', content: 'ok' }] } });

  function appWithTranscript(source: 'web' | 'terminal' = 'web', narrateQueryFn?: NarrateQueryFn) {
    const projectsDir = makeTmpDir('wt-routes');
    mkdirSync(join(projectsDir, 'p'), { recursive: true });
    writeFileSync(join(projectsDir, 'p', 'w1.jsonl'), transcript);
    const made = makeApp({ projectsDir, narrateQueryFn });
    made.db.insert(sessions).values({ id: 'w1', projectDir: 'p', cwd: '/w/z', title: 'wt', lastAt: 300, source, permissionMode: 'acceptEdits' }).run();
    return made;
  }

  it('GET /walkthrough returns the spine with the session', async () => {
    const { app } = appWithTranscript();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/w1/walkthrough' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.session.id).toBe('w1');
    expect(body.walkthrough.steps).toHaveLength(1);
    expect(body.walkthrough.steps[0]).toMatchObject({ id: 'toolu_E1', narration: 'Adding a margin.' });
  });

  it('GET /walkthrough 404s an unknown session and is empty for a row without a file', async () => {
    const { app } = makeApp();
    expect((await app.inject({ method: 'GET', url: '/api/sessions/nope/walkthrough' })).statusCode).toBe(404);
    const res = await app.inject({ method: 'GET', url: '/api/sessions/s1/walkthrough' });
    expect(res.statusCode).toBe(200);
    expect(res.json().walkthrough.steps).toEqual([]);
  });

  it('GET /walkthrough/summary counts', async () => {
    const { app } = appWithTranscript();
    const res = await app.inject({ method: 'GET', url: '/api/sessions/w1/walkthrough/summary' });
    expect(res.json()).toEqual({ steps: 1, files: 1, blindAlleys: 0, subagents: 0 });
  });

  /** A narrate query that yields `frames` — or throws, when handed an Error. */
  const scripted = (frames: unknown[] | Error): NarrateQueryFn => () => (async function* () {
    if (frames instanceof Error) throw frames;
    yield* frames;
  })();
  const answered = (text: string) => [
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', result: text },
  ];
  const NARRATION = '```json\n{"intents":[{"title":"Margin","summary":"Adds a margin.","steps":["toolu_E1"]}]}\n```';

  async function narrated(app: FastifyInstance) {
    const res = await app.inject({ method: 'POST', url: '/api/sessions/w1/walkthrough/narrate' });
    expect(res.statusCode).toBe(202);
    let w: any;
    await vi.waitFor(async () => {
      w = (await app.inject({ method: 'GET', url: '/api/sessions/w1/walkthrough' })).json().walkthrough;
      expect(w.narrationPending).toBe(false);
    });
    return w;
  }

  it('POST narrate answers 202 at once, goes pending, sends nothing into the session, and lands the narration', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const prompts: string[] = [];
    const { app, sendCalls, startCalls, hub } = appWithTranscript('web', ({ prompt }) => (async function* () {
      prompts.push(prompt);
      await held;
      yield* answered(NARRATION);
    })());
    const events = subscribeFake(hub, 'session:w1');
    const res = await app.inject({ method: 'POST', url: '/api/sessions/w1/walkthrough/narrate' });
    expect(res.statusCode).toBe(202);
    const pending = (await app.inject({ method: 'GET', url: '/api/sessions/w1/walkthrough' })).json().walkthrough;
    expect(pending).toMatchObject({ narration: null, narrationPending: true, narrationFailed: false });
    expect(sendCalls).toEqual([]);
    expect(startCalls).toEqual([]);
    expect(prompts[0]).toContain('STEP 1 · id toolu_E1 · src/a.ts');

    release();
    await vi.waitFor(async () => {
      const w = (await app.inject({ method: 'GET', url: '/api/sessions/w1/walkthrough' })).json().walkthrough;
      expect(w.narrationPending).toBe(false);
      expect(w.narration).toEqual({
        intents: [{ title: 'Margin', summary: 'Adds a margin.', steps: ['toolu_E1'], considered: [], abandoned: false }],
        staleSteps: 0,
      });
    });
    // Once as it went pending, once as it landed.
    expect(events.filter((e) => e.event === 'walkthrough_narration')).toHaveLength(2);
  });

  it('POST narrate refuses a second run while one is in flight, and a walkthrough with no steps', async () => {
    const { app } = appWithTranscript('web', () => (async function* () { await new Promise(() => {}); })());
    expect((await app.inject({ method: 'POST', url: '/api/sessions/w1/walkthrough/narrate' })).statusCode).toBe(202);
    const again = await app.inject({ method: 'POST', url: '/api/sessions/w1/walkthrough/narrate' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'narrate_running' });

    const { app: bare, db } = makeApp();
    db.insert(sessions).values({ id: 'w2', projectDir: 'p', cwd: '/w/z', title: 'empty', lastAt: 1, source: 'web', permissionMode: 'acceptEdits' }).run();
    const none = await bare.inject({ method: 'POST', url: '/api/sessions/w2/walkthrough/narrate' });
    expect(none.statusCode).toBe(400);
    expect(none.json()).toEqual({ error: 'no_steps' });
    expect((await bare.inject({ method: 'POST', url: '/api/sessions/nope/walkthrough/narrate' })).statusCode).toBe(404);
  });

  it('POST narrate accepts a terminal session, a running one and one with a pending rewind', async () => {
    const terminal = appWithTranscript('terminal', scripted(answered(NARRATION)));
    expect((await narrated(terminal.app)).narration.intents[0].title).toBe('Margin');

    const running = appWithTranscript('web', scripted(answered(NARRATION)));
    running.runner.status = () => 'working';
    running.registry.get = (id: string) => (id === 'w1' ? { sessionId: 'w1', pid: 1, status: 'working' } : undefined);
    expect((await narrated(running.app)).narration.intents[0].title).toBe('Margin');

    const rewinding = appWithTranscript('web', scripted(answered(NARRATION)));
    rewinding.db.insert(pendingRewinds).values({
      sessionId: 'w1', targetUuid: 'u1', forkUuid: 'u0', dropsTurn: null, hiddenCount: 3, text: 'add margin', priorDraft: '', createdAt: 1,
    }).run();
    expect((await narrated(rewinding.app)).narration.intents[0].title).toBe('Margin');
  });

  it('a refusal, a garbage answer and a thrown query each land as their own failure', async () => {
    const refusedByStop = appWithTranscript('web', scripted([
      { type: 'assistant', message: { content: [], stop_reason: 'refusal' } },
      { type: 'result', subtype: 'success', is_error: true, stop_reason: 'refusal', result: '' },
    ]));
    expect(await narrated(refusedByStop.app)).toMatchObject({ narration: null, narrationFailed: true, narrationFailure: 'refused' });

    // How the refusal of 2026-09-29 arrived: an API error whose text says so.
    const refusedByError = appWithTranscript('web', scripted([
      { type: 'assistant', message: { content: [{ type: 'text', text: 'API Error: Claude Code is unable to respond to this request, which appears to violate our Usage Policy. Details: [reasoning_extraction]' }] } },
      { type: 'result', subtype: 'success', is_error: true, stop_reason: null, result: 'API Error: Claude Code is unable to respond to this request, which appears to violate our Usage Policy.' },
    ]));
    expect((await narrated(refusedByError.app)).narrationFailure).toBe('refused');

    const garbage = appWithTranscript('web', scripted(answered('Sure! Here is what happened: a margin.')));
    expect(await narrated(garbage.app)).toMatchObject({ narrationFailed: true, narrationFailure: 'unparsable' });

    const thrown = appWithTranscript('web', scripted(new Error('spawn claude ENOENT')));
    expect(await narrated(thrown.app)).toMatchObject({ narrationFailed: true, narrationFailure: 'error' });

    const overloaded = appWithTranscript('web', scripted([
      { type: 'result', subtype: 'success', is_error: true, stop_reason: null, result: 'API Error: 529 Overloaded' },
    ]));
    expect((await narrated(overloaded.app)).narrationFailure).toBe('error');
  });

  it('a new run after a failure clears it; the previous intents stay while it is pending', async () => {
    let answer: unknown[] | Error = new Error('boom');
    let gate: Promise<void> = Promise.resolve();
    const { app } = appWithTranscript('web', () => (async function* () {
      await gate;
      if (answer instanceof Error) throw answer;
      yield* answer;
    })());
    expect((await narrated(app)).narrationFailure).toBe('error');
    answer = answered(NARRATION);
    expect((await narrated(app)).narration.intents[0].title).toBe('Margin');

    let open!: () => void;
    gate = new Promise((r) => { open = r; });
    await app.inject({ method: 'POST', url: '/api/sessions/w1/walkthrough/narrate' });
    const pending = (await app.inject({ method: 'GET', url: '/api/sessions/w1/walkthrough' })).json().walkthrough;
    expect(pending).toMatchObject({ narrationPending: true, narrationFailed: false, narrationFailure: null });
    expect(pending.narration.intents[0].title).toBe('Margin');
    // Let the run land before the test's database is closed under it.
    open();
    await vi.waitFor(async () => {
      expect((await app.inject({ method: 'GET', url: '/api/sessions/w1/walkthrough' })).json().walkthrough.narrationPending).toBe(false);
    });
  });
});

describe('background task routes', () => {
  const started = (over: Record<string, unknown>) =>
    ({ type: 'system', subtype: 'task_started', session_id: 's1', description: 'dev server', ...over }) as any;
  const notified = (task_id: string) =>
    ({ type: 'system', subtype: 'task_notification', session_id: 's1', task_id, status: 'completed', summary: '' }) as any;

  /** `s1` with a running shell `sh1` whose output goes to a real file, and a Runner that can stop it. */
  function withShell(opts: { output?: string | null } = {}) {
    const made = makeApp();
    const dir = makeTmpDir('task-out');
    const path = join(dir, 'sh1.output');
    if (opts.output !== null) writeFileSync(path, opts.output ?? 'ready on :5173\n');
    made.backgroundTasks.feedTask(
      's1',
      started({ task_id: 'sh1', task_type: 'local_bash', tool_use_id: 'tu1', is_backgrounded: true }),
      () => ({ name: 'Bash', input: { command: 'npm run dev' }, outputPath: path }),
    );
    const stopTask = vi.fn(async (_id: string, _taskId: string) => true);
    (made.runner as any).stopTask = stopTask;
    return { ...made, path, dir, stopTask };
  }

  it('POST .../stop sends the stop for a running task and answers 204, leaving the task running', async () => {
    const { app, stopTask, backgroundTasks } = withShell();
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/tasks/sh1/stop' });
    expect(res.statusCode).toBe(204);
    expect(stopTask).toHaveBeenCalledWith('s1', 'sh1');
    // Its notification ends it, not the route.
    expect(backgroundTasks.get('s1', 'sh1')?.state).toBe('running');
  });

  it('POST .../stop takes a running subagent by its task id', async () => {
    const { app, stopTask, subagents } = withShell();
    subagents.feedTask('s1', started({ task_id: 'ag1', task_type: 'local_agent', tool_use_id: 'tuA' }));
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/tasks/ag1/stop' });
    expect(res.statusCode).toBe(204);
    expect(stopTask).toHaveBeenCalledWith('s1', 'ag1');
  });

  it('POST .../stop 404s a task the session never had, and a session with no live query', async () => {
    const { app, stopTask, runner } = withShell();
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/tasks/nope/stop' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s2/tasks/sh1/stop' })).statusCode).toBe(404);
    expect(stopTask).not.toHaveBeenCalled();
    (runner as any).stopTask = vi.fn(async () => false);
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/tasks/sh1/stop' })).statusCode).toBe(404);
  });

  it('POST .../stop 409s a task or subagent that has already ended', async () => {
    const { app, stopTask, backgroundTasks, subagents } = withShell();
    backgroundTasks.feedTask('s1', notified('sh1'));
    subagents.feedTask('s1', started({ task_id: 'ag1', task_type: 'local_agent' }));
    subagents.feedTask('s1', notified('ag1'));
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/tasks/sh1/stop' })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/tasks/ag1/stop' })).statusCode).toBe(409);
    expect(stopTask).not.toHaveBeenCalled();
  });

  it('GET .../output returns the tail with its byte offsets', async () => {
    const { app } = withShell({ output: 'héllo\nready\n' });
    const res = await app.inject({ url: '/api/sessions/s1/tasks/sh1/output' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ text: 'héllo\nready\n', start: 0, end: Buffer.byteLength('héllo\nready\n') });
  });

  it('GET .../output?maxBytes reads a shorter tail, never one longer than OUTPUT_TAIL_BYTES, and ignores garbage', async () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i}\n`).join('');
    const { app, path } = withShell({ output: lines });
    const size = Buffer.byteLength(lines);
    const read = async (q: string) => (await app.inject({ url: `/api/sessions/s1/tasks/sh1/output${q}` })).json();

    const short = await read('?maxBytes=14');
    expect(short).toEqual({ text: 'line 9\n', start: size - 7, end: size });

    for (const q of ['', '?maxBytes=abc', '?maxBytes=-5', '?maxBytes=0', '?maxBytes=1.5', '?maxBytes=']) {
      expect(await read(q), q).toEqual({ text: lines, start: 0, end: size });
    }

    // Over the cap: the bound is OUTPUT_TAIL_BYTES, as without the parameter.
    const big = 'x'.repeat(OUTPUT_TAIL_BYTES) + '\n' + 'tail\n';
    writeFileSync(path, big);
    const capped = await read(`?maxBytes=${OUTPUT_TAIL_BYTES * 4}`);
    expect(capped).toEqual(await read(''));
    expect(capped.start).toBeGreaterThan(0);
  });

  it('GET .../output 410s once the file is gone, and 404s a task without an output path', async () => {
    const { app, backgroundTasks } = withShell({ output: null });
    expect((await app.inject({ url: '/api/sessions/s1/tasks/sh1/output' })).statusCode).toBe(410);
    backgroundTasks.feedTask('s1', started({ task_id: 'wf', task_type: 'local_workflow' }));
    expect((await app.inject({ url: '/api/sessions/s1/tasks/wf/output' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/sessions/s1/tasks/unknown/output' })).statusCode).toBe(404);
  });

  it('GET .../output reads only the path recorded for that task', async () => {
    const { app, dir } = withShell();
    // A file beside it, reachable only by a path this route would have to build.
    writeFileSync(join(dir, 'other.output'), 'secret\n');
    for (const url of [
      '/api/sessions/s1/tasks/other/output',
      '/api/sessions/s1/tasks/..%2Fother/output',
      `/api/sessions/s1/tasks/${encodeURIComponent(join(dir, 'other.output'))}/output`,
    ]) {
      const res = await app.inject({ url });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain('secret');
    }
  });
});

describe('branch status routes', () => {
  /** A repository on a feature branch, so a PR is looked up for it. */
  function featureRepo(): string {
    const dir = makeTmpDir('branch-routes');
    mkdirSync(join(dir, '.git', 'refs', 'heads'), { recursive: true });
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/feature\n');
    writeFileSync(join(dir, '.git', 'refs/heads/main'), `${'a'.repeat(40)}\n`);
    return dir;
  }

  function storeWith(settingValues: Record<string, string>, gh: 'ready' | 'missing' | 'logged_out' = 'ready') {
    const lookupPr = vi.fn(async () => ({ kind: 'none' as const }));
    const readLines = vi.fn(async () => null);
    const store = new BranchStatusStore({
      git: gitStore,
      settings: { get: (k) => settingValues[k] ?? '' },
      lookupPr, readLines,
      ghAvailability: async () => gh,
    });
    return { store, lookupPr, readLines };
  }

  it('GET /api/gh-status reports why gh cannot serve the PR switch', async () => {
    const { store } = storeWith({}, 'logged_out');
    const { app } = makeApp({ branchStatus: store });
    expect(res200(await app.inject({ method: 'GET', url: '/api/gh-status' }))).toMatchObject({ status: 'logged_out', brew: expect.any(Boolean) });
    store.close();
  });

  it('POST /api/branch-status/refresh looks up the PR of every watched working tree', async () => {
    const dir = featureRepo();
    const { store, lookupPr } = storeWith({ header_pull_request: 'true' });
    store.watchSession('s1', dir);
    await vi.waitFor(() => expect(lookupPr).toHaveBeenCalledTimes(1));
    const { app } = makeApp({ branchStatus: store });
    expect(res200(await app.inject({ method: 'POST', url: '/api/branch-status/refresh' }))).toEqual({ ok: true });
    await vi.waitFor(() => expect(lookupPr).toHaveBeenCalledTimes(2));
    expect(lookupPr).toHaveBeenLastCalledWith(dir, 'feature');
    store.close();
  });

  it('PATCH /api/settings applies a branch status key at once, and leaves the store alone for others', async () => {
    const { store } = storeWith({});
    const settingsChanged = vi.spyOn(store, 'settingsChanged');
    const { app } = makeApp({ branchStatus: store });
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { confirm_before_clear: 'false' } });
    expect(settingsChanged).not.toHaveBeenCalled();
    await app.inject({
      method: 'PATCH', url: '/api/settings',
      payload: { header_line_changes: 'split', header_pull_request: 'true' },
    });
    expect(settingsChanged).toHaveBeenCalledTimes(1);
    store.close();
  });

  it('POST /api/sessions starts the watch for a browser that subscribed before the row existed', async () => {
    const dir = featureRepo();
    const { store } = storeWith({});
    const watchSession = vi.spyOn(store, 'watchSession');
    const { app, hub } = makeApp({ branchStatus: store });
    subscribeFake(hub, 'session:web-9');
    const res = await app.inject({
      method: 'POST', url: '/api/sessions', payload: { cwd: dir, prompt: 'go', permissionMode: 'default' },
    });
    expect(res.statusCode).toBe(201);
    expect(watchSession).toHaveBeenCalledWith('web-9', dir);
    store.close();
  });
});

describe('/api/directory', () => {
  it('GET says what a typed path is, ~ expanded', async () => {
    const { app } = makeApp();
    const dir = makeTmpDir('dirstate');
    const file = join(dir, 'f.txt');
    writeFileSync(file, 'x');
    const ask = async (path: string) =>
      (await app.inject({ method: 'GET', url: `/api/directory?${new URLSearchParams({ path })}` })).json();
    expect(await ask(dir)).toEqual({ path: dir, state: 'directory' });
    expect(await ask(join(dir, 'nope'))).toEqual({ path: join(dir, 'nope'), state: 'missing' });
    expect(await ask(file)).toEqual({ path: file, state: 'not_a_directory' });
    expect(await ask('relative/dir')).toEqual({ path: 'relative/dir', state: 'not_absolute' });
    expect(await ask('~')).toEqual({ path: homedir(), state: 'directory' });
    const empty = await app.inject({ method: 'GET', url: '/api/directory?path=' });
    expect(empty.statusCode).toBe(400);
  });

  it('POST creates the directory and its missing parents', async () => {
    const { app } = makeApp();
    const target = join(makeTmpDir('mkdir'), 'a', 'b');
    const res = await app.inject({ method: 'POST', url: '/api/directory', payload: { path: target } });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ path: target });
    expect(statSync(target).isDirectory()).toBe(true);
    // Answering the question twice, or after Finder made it, is still a yes.
    const again = await app.inject({ method: 'POST', url: '/api/directory', payload: { path: target } });
    expect(again.statusCode).toBe(201);
  });

  it('POST refuses a relative path and a file in the way', async () => {
    const { app } = makeApp();
    const dir = makeTmpDir('mkdir');
    const file = join(dir, 'f.txt');
    writeFileSync(file, 'x');
    const post = (path: string) => app.inject({ method: 'POST', url: '/api/directory', payload: { path } });
    const relative = await post('relative/dir');
    expect([relative.statusCode, relative.json()]).toEqual([400, { error: 'not_absolute' }]);
    for (const path of [file, join(file, 'below')]) {
      const res = await post(path);
      expect([res.statusCode, res.json()], path).toEqual([409, { error: 'not_a_directory' }]);
    }
  });
});

describe('GET /api/dirs', () => {
  const list = async (app: FastifyInstance, path?: string) => {
    const res = await app.inject({ method: 'GET', url: path === undefined ? '/api/dirs' : `/api/dirs?${new URLSearchParams({ path })}` });
    return { status: res.statusCode, body: res.json() };
  };

  it('lists home with no path, and ~ as home', async () => {
    const { app } = makeApp();
    const home = makeTmpDir('dirshome');
    mkdirSync(join(home, 'Projects'));
    vi.stubEnv('HOME', home);
    try {
      for (const path of [undefined, '', '~']) {
        expect(await list(app, path), String(path)).toEqual({
          status: 200,
          body: { path: home, dirs: [{ name: 'Projects', hasChildren: false }], truncated: false },
        });
      }
      expect((await list(app, '~/Projects')).body.path).toBe(join(home, 'Projects'));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('answers sub-directories only, hidden ones left out, sorted without case, with hasChildren', async () => {
    const { app } = makeApp();
    const dir = makeTmpDir('dirs');
    mkdirSync(join(dir, 'beta', 'inner'), { recursive: true });
    mkdirSync(join(dir, 'Alpha', '.hidden'), { recursive: true });
    writeFileSync(join(dir, 'Alpha', 'file.txt'), 'x');
    mkdirSync(join(dir, '.git'));
    mkdirSync(join(dir, 'gamma'));
    writeFileSync(join(dir, 'notes.md'), 'x');
    symlinkSync(join(dir, 'beta'), join(dir, 'linked'));
    symlinkSync(join(dir, 'notes.md'), join(dir, 'filelink'));
    symlinkSync(join(dir, 'gone'), join(dir, 'dangling'));
    const { status, body } = await list(app, dir);
    expect(status).toBe(200);
    expect(body).toEqual({
      path: dir,
      dirs: [
        { name: 'Alpha', hasChildren: false },
        { name: 'beta', hasChildren: true },
        { name: 'gamma', hasChildren: false },
        { name: 'linked', hasChildren: true },
      ],
      truncated: false,
    });
  });

  it('answers the resolved path', async () => {
    const { app } = makeApp();
    const dir = makeTmpDir('dirs');
    mkdirSync(join(dir, 'a'));
    expect((await list(app, `${dir}/a/..`)).body.path).toBe(dir);
    const root = await list(app, '/');
    expect(root.status).toBe(200);
    expect(root.body.path).toBe('/');
  });

  it('refuses a relative path, a missing one and a file', async () => {
    const { app } = makeApp();
    const dir = makeTmpDir('dirs');
    writeFileSync(join(dir, 'f.txt'), 'x');
    expect(await list(app, 'relative/dir')).toEqual({ status: 400, body: { error: 'not_absolute' } });
    expect(await list(app, join(dir, 'nope'))).toEqual({ status: 404, body: { error: 'not_found' } });
    expect(await list(app, join(dir, 'f.txt'))).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it('refuses a path given twice with 400, and one statSync rejects with 404', async () => {
    const { app } = makeApp();
    const twice = await app.inject({ method: 'GET', url: '/api/dirs?path=%2Fa&path=%2Fb' });
    expect([twice.statusCode, twice.json()]).toEqual([400, { error: 'bad_path' }]);
    expect(await list(app, '/tmp/a\0b')).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it.skipIf(process.getuid?.() === 0)('answers 403 for a directory it cannot read, and false for a child it cannot', async () => {
    const { app } = makeApp();
    const dir = makeTmpDir('dirs');
    mkdirSync(join(dir, 'locked', 'inner'), { recursive: true });
    chmodSync(join(dir, 'locked'), 0o000);
    try {
      expect((await list(app, dir)).body.dirs).toEqual([{ name: 'locked', hasChildren: false }]);
      expect(await list(app, join(dir, 'locked'))).toEqual({ status: 403, body: { error: 'unreadable' } });
    } finally {
      chmodSync(join(dir, 'locked'), 0o755);
    }
  });

  it('cuts the list at DIRS_MAX and says so', async () => {
    const { app } = makeApp();
    const dir = makeTmpDir('dirs');
    const names = Array.from({ length: DIRS_MAX + 1 }, (_, i) => `d${String(i).padStart(4, '0')}`);
    for (const name of names) mkdirSync(join(dir, name));
    const { body } = await list(app, dir);
    expect(body.truncated).toBe(true);
    expect(body.dirs.map((d: { name: string }) => d.name)).toEqual(names.slice(0, DIRS_MAX));
  });
});

// ---------------------------------------------------------------------------
// Reports to Orbital's GitHub (docs/superpowers/specs/2026-10-20-report-to-github-design.md)
// ---------------------------------------------------------------------------

describe('issue routes', () => {
  const post = (app: FastifyInstance, payload: unknown) =>
    app.inject({ method: 'POST', url: '/api/issues', payload: payload as any });

  it('POST /api/issues files the reviewed title and body and remembers the issue on its error row', async () => {
    const createIssue = vi.fn(async () => ({ kind: 'created' as const, url: 'https://github.com/slothworks-apps/orbital/issues/7' }));
    const { app, errors, hub } = makeApp({ createIssue });
    const row = errors.record({ source: 'server', kind: 'session_failed', message: 'spawn ENOENT' });
    const received = subscribeFake(hub, 'errors');
    const body = res200(await post(app, { title: '  spawn ENOENT ', body: '### What happened', errorId: row.id }));
    expect(body).toEqual({ url: 'https://github.com/slothworks-apps/orbital/issues/7' });
    expect(createIssue).toHaveBeenCalledWith({ title: 'spawn ENOENT', body: '### What happened' });
    expect(errors.list().errors[0].issueUrl).toBe('https://github.com/slothworks-apps/orbital/issues/7');
    expect(received).toContainEqual(expect.objectContaining({ event: 'reported', id: row.id }));
  });

  it('POST /api/issues refuses what GitHub would, before gh runs', async () => {
    const createIssue = vi.fn();
    const { app } = makeApp({ createIssue });
    for (const payload of [
      { title: ' ', body: 'b' },
      { title: 'x'.repeat(257), body: 'b' },
      { title: 't', body: 'x'.repeat(65_537) },
      { title: 't', body: 'b', errorId: 'one' },
      { title: 't' },
    ]) {
      expect((await post(app, payload)).statusCode).toBe(400);
    }
    expect(createIssue).not.toHaveBeenCalled();
  });

  it('POST /api/issues answers 409 with the reason when gh cannot file it, 502 with what gh said otherwise', async () => {
    const outcomes = [
      { kind: 'unavailable' as const, reason: 'logged_out' as const },
      { kind: 'failed' as const, message: 'HTTP 410: Issues are disabled' },
      { kind: 'timeout' as const },
    ];
    const { app } = makeApp({ createIssue: async () => outcomes.shift()! });
    const unavailable = await post(app, { title: 't', body: 'b' });
    expect(unavailable.statusCode).toBe(409);
    expect(unavailable.json()).toEqual({ error: 'logged_out' });
    const failed = await post(app, { title: 't', body: 'b' });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({ error: 'HTTP 410: Issues are disabled' });
    const late = await post(app, { title: 't', body: 'b' });
    expect(late.statusCode).toBe(504);
    expect(late.json()).toEqual({ error: 'timeout' });
  });

  it('GET /api/issues/similar passes the title on and keeps "could not search" apart from "none"', async () => {
    const findSimilarIssues = vi.fn(async (title: string) => (title === 'down' ? null : []));
    const { app } = makeApp({ findSimilarIssues });
    expect(res200(await app.inject({ method: 'GET', url: '/api/issues/similar?title=down' }))).toEqual({ issues: null });
    expect(res200(await app.inject({ method: 'GET', url: '/api/issues/similar?title=spawn' }))).toEqual({ issues: [] });
    expect((await app.inject({ method: 'GET', url: '/api/issues/similar' })).statusCode).toBe(400);
  });

  it('POST /api/issues/duplicates returns the matches, and says which half failed', async () => {
    const match = { number: 3, title: 'Map blank', url: 'https://github.com/slothworks-apps/orbital/issues/3', state: 'open' as const, why: 'same' };
    const outcomes = [{ kind: 'checked' as const, matches: [match] }, { kind: 'failed' as const, reason: 'list' as const }];
    const checkDuplicates = vi.fn(async () => outcomes.shift()!);
    const { app } = makeApp({ checkDuplicates });
    const url = '/api/issues/duplicates';
    expect(res200(await app.inject({ method: 'POST', url, payload: { title: ' Map ', body: 'b', model: 'haiku' } }))).toEqual({ matches: [match] });
    expect(checkDuplicates).toHaveBeenCalledWith({ title: 'Map', body: 'b' }, 'haiku');
    const failed = await app.inject({ method: 'POST', url, payload: { title: 'Map', body: 'b', model: 'claude-sonnet-5[1m]' } });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({ error: 'list' });
    expect((await app.inject({ method: 'POST', url, payload: { title: '', body: 'b', model: 'haiku' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url, payload: { title: 'Map', body: 'b', model: '--settings=x' } })).statusCode).toBe(400);
  });
});

describe('GET /api/sessions/:id/context-report', () => {
  const report = (totalTokens: number) => ({
    model: 'claude-opus-5', totalTokens, rawMaxTokens: 200000, percentage: 1,
    categories: [], mcpTools: [], memoryFiles: [], agents: [], skills: [],
  });

  /** `w1`, an Orbital session whose live query answers `answer`. */
  function withLive(answer: unknown) {
    const made = makeApp();
    made.db.insert(sessions).values({ id: 'w1', projectDir: 'p', cwd: '/w/z', title: 'web', lastAt: 300, source: 'web' }).run();
    (made.runner as any).status = (id: string) => (id === 'w1' ? 'needs_input' : undefined);
    const contextReport = vi.fn(async (_id: string) => answer);
    (made.runner as any).contextReport = contextReport;
    return { ...made, contextReport };
  }

  it('takes a fresh one from a live session, keeps it and republishes the session, adding nothing to the transcript', async () => {
    const { app, hub, db, contextReport } = withLive({ report: report(1000) });
    const transcript = subscribeFake(hub, 'session:w1');
    const list = subscribeFake(hub, 'sessions');
    const body = res200(await app.inject({ url: '/api/sessions/w1/context-report' }));
    expect(body).toMatchObject({ report: report(1000), fresh: true });
    expect(contextReport).toHaveBeenCalledWith('w1');
    expect(transcript).toEqual([]);
    const at = keptContextReport(db, 'w1')?.takenAt;
    expect(at).toBe(Date.parse(body.takenAt));
    expect(list.at(-1)).toMatchObject({ event: 'upsert', session: { id: 'w1', contextReportAt: at } });
  });

  it('answers the kept report for a session that is not running, or held by a terminal', async () => {
    const { app, db, contextReport } = withLive({ report: report(1000) });
    keepContextReport(db, 's1', { report: report(7), takenAt: Date.parse('2026-11-19T10:00:00Z'), origin: { kind: 'readout' } });
    keepContextReport(db, 's2', { report: report(8), takenAt: Date.parse('2026-11-19T11:00:00Z'), origin: { kind: 'readout' } });
    // s1 is held by a terminal; s2 has a row and no process.
    expect(res200(await app.inject({ url: '/api/sessions/s1/context-report' })))
      .toEqual({ report: report(7), takenAt: '2026-11-19T10:00:00.000Z', fresh: false });
    expect(res200(await app.inject({ url: '/api/sessions/s2/context-report' })))
      .toEqual({ report: report(8), takenAt: '2026-11-19T11:00:00.000Z', fresh: false });
    expect(contextReport).not.toHaveBeenCalled();
  });

  it('says no_report for a session with none, and not_found for one nobody knows', async () => {
    const { app } = withLive({ error: 'not_running' });
    for (const id of ['s2', 'w1']) {
      const res = await app.inject({ url: `/api/sessions/${id}/context-report` });
      expect([res.statusCode, res.json().error]).toEqual([404, 'no_report']);
    }
    const unknown = await app.inject({ url: '/api/sessions/nope/context-report' });
    expect([unknown.statusCode, unknown.json().error]).toEqual([404, 'not_found']);
  });

  it('passes a failed taking on with its own status, and the kept report as earlier', async () => {
    for (const [error, code] of [['unsupported', 409], ['timeout', 504], ['failed', 502]] as const) {
      const { app, db } = withLive(error === 'failed' ? { error, message: 'unreadable', detail: null } : { error });
      const bare = await app.inject({ url: '/api/sessions/w1/context-report' });
      expect([bare.statusCode, bare.json()]).toEqual([code, { error }]);
      keepContextReport(db, 'w1', { report: report(5), takenAt: Date.parse('2026-11-19T09:00:00Z'), origin: { kind: 'readout' } });
      const withEarlier = await app.inject({ url: '/api/sessions/w1/context-report' });
      expect(withEarlier.json()).toEqual({ error, earlier: { report: report(5), takenAt: '2026-11-19T09:00:00.000Z' } });
    }
  });

  it('records a failed taking in the error log, with what the CLI said', async () => {
    const { app, errors } = withLive({ error: 'failed', message: 'The CLI refused the context report request: boom', detail: 'stack' });
    expect((await app.inject({ url: '/api/sessions/w1/context-report' })).statusCode).toBe(502);
    expect(errors.list().errors).toMatchObject([
      { kind: 'context_report_failed', sessionId: 'w1', message: 'The CLI refused the context report request: boom', detail: 'stack' },
    ]);
  });

  it('answers the kept report when the session stopped while it counted', async () => {
    const made = withLive(null);
    const { app, db, runner, errors } = made;
    keepContextReport(db, 'w1', { report: report(5), takenAt: Date.parse('2026-11-19T09:00:00Z'), origin: { kind: 'readout' } });
    made.contextReport.mockImplementation(async () => {
      (runner as any).status = () => undefined;
      return { error: 'failed', message: 'query closed', detail: null };
    });
    expect(res200(await app.inject({ url: '/api/sessions/w1/context-report' })))
      .toEqual({ report: report(5), takenAt: '2026-11-19T09:00:00.000Z', fresh: false });
    expect(errors.list().errors).toEqual([]);
  });

  it('keeps nothing for a session the sweep deleted while it counted', async () => {
    const made = withLive(null);
    const { app, db, hub } = made;
    made.contextReport.mockImplementation(async () => {
      db.delete(sessions).where(eq(sessions.id, 'w1')).run();
      return { report: report(1000) };
    });
    const list = subscribeFake(hub, 'sessions');
    const res = await app.inject({ url: '/api/sessions/w1/context-report' });
    expect([res.statusCode, res.json().error]).toEqual([404, 'not_found']);
    expect(keptContextReport(db, 'w1')).toBeNull();
    expect(list).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Generated views (spec 2026-11-18-generated-views-design)
// ---------------------------------------------------------------------------

describe('generated views', () => {
  const HTML = '<p>hi</p>';
  const line = (o: object) => JSON.stringify(o) + '\n';

  /** An app with views, session `sv` in its transcript calling show_view twice (the second updating the first). */
  function viewsApp() {
    const projectsDir = makeTmpDir('views-routes');
    mkdirSync(join(projectsDir, 'p'), { recursive: true });
    writeFileSync(
      join(projectsDir, 'p', 'sv.jsonl'),
      line({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-11-18T10:00:00.000Z', message: { role: 'user', content: 'go' } }) +
        line({
          type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-11-18T10:01:00.000Z',
          message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_v1', name: VIEW_TOOL, input: { title: 'Chart', html: HTML, liveDomains: ['api.github.com'] } }] },
        }) +
        line({
          type: 'user', uuid: 'u2', parentUuid: 'a1', timestamp: '2026-11-18T10:01:01.000Z',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_v1', content: 'View toolu_v1: shown.' }] },
        }) +
        line({
          type: 'assistant', uuid: 'a2', parentUuid: 'u2', timestamp: '2026-11-18T10:02:00.000Z',
          message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_v2', name: VIEW_TOOL, input: { title: 'Chart 2', html: HTML, replaces: 'toolu_v1' } }] },
        }),
    );
    const made = makeApp({ projectsDir, views: true });
    made.db.insert(sessions)
      .values({ id: 'sv', projectDir: 'p', cwd: '/w/v', title: 'views', lastAt: 300, source: 'web', permissionMode: null })
      .run();
    return made;
  }

  it("answers a view's payload, and 404s another session's or an unknown call", async () => {
    const { app } = viewsApp();
    const body = res200(await app.inject({ method: 'GET', url: '/api/sessions/sv/views/toolu_v2' }));
    expect(body).toMatchObject({ viewId: 'toolu_v1', toolUseId: 'toolu_v2', title: 'Chart 2', kind: 'html', html: HTML, waiting: false });
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s1/views/toolu_v2' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/sv/views/toolu_nope' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/nope/views/toolu_v2' })).statusCode).toBe(404);
  });

  it('serves the data copy of a call as copied, and 404s a call without one', async () => {
    const { app, viewsDataDir } = viewsApp();
    mkdirSync(join(viewsDataDir, 'views', 'sv'), { recursive: true });
    writeFileSync(join(viewsDataDir, 'views', 'sv', 'toolu_v1.csv'), 'a,b\n1,2\n');
    const res = await app.inject({ method: 'GET', url: '/api/sessions/sv/views/toolu_v1/data' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.body).toBe('a,b\n1,2\n');
    expect((await app.inject({ method: 'GET', url: '/api/sessions/sv/views/toolu_v2/data' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s1/views/toolu_v1/data' })).statusCode).toBe(404);
  });

  it('allows live domains per session, keeps them, tells every client and refuses what is not an https host', async () => {
    const { app, hub } = viewsApp();
    const received = subscribeFake(hub, 'session:sv');
    const post = (domains: unknown) => app.inject({ method: 'POST', url: '/api/sessions/sv/view-domains', payload: { domains } });
    expect((await post(['http://api.github.com'])).statusCode).toBe(400);
    expect((await post(['localhost'])).statusCode).toBe(400);
    expect((await post([])).statusCode).toBe(400);
    expect((await post(Array.from({ length: 17 }, (_, i) => `a${i}.example.com`))).statusCode).toBe(400);
    expect(res200(await post(['https://API.github.com/', 'api.github.com']))).toEqual({ domains: ['api.github.com'] });
    expect(received).toContainEqual({ topic: 'session:sv', event: 'view_domains', domains: ['api.github.com'] });
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/sv/views/toolu_v1' })).approvedDomains).toEqual(['api.github.com']);
  });

  it('lists one media item per view only to a client that asks, and only while Labs has views on', async () => {
    const { app, settings } = viewsApp();
    const items = async (url: string) => res200(await app.inject({ method: 'GET', url })).items;
    expect(await items('/api/sessions/sv/media?views=1')).toEqual([]);
    settings.set(VIEWS_ENABLED_KEY, 'true');
    expect(await items('/api/sessions/sv/media')).toEqual([]);
    expect(await items('/api/sessions/sv/media?views=1')).toEqual([{
      id: 'view:toolu_v1', kind: 'view', source: 'view', messageId: 'a2:0', ts: '2026-11-18T10:02:00.000Z',
      view: { id: 'toolu_v1', toolUseId: 'toolu_v2', title: 'Chart 2' },
    }]);
  });

  it("answers a waiting view's decision with its value, or cancels it, and refuses anything else", async () => {
    const { app, runner } = makeApp();
    const answered: any[] = [];
    runner.pendingDecision = (id: string) =>
      id === 's1' ? { id: 'toolu_w', kind: 'view', input: { viewId: 'toolu_w', title: 'Pick' }, createdAt: 1 } : null;
    runner.answerDecision = ((id: string, decisionId: string, answer: unknown) => {
      answered.push(answer);
      return decisionId === 'toolu_w';
    });
    const post = (payload: unknown) => app.inject({ method: 'POST', url: '/api/sessions/s1/decision/toolu_w', payload: payload as any });
    expect(res200(await post({ value: { colour: 'red' } }))).toEqual({ ok: true });
    expect(res200(await post({ value: null }))).toEqual({ ok: true });
    expect(res200(await post({ approved: false, message: 'Closed' }))).toEqual({ ok: true });
    expect(answered).toEqual([{ value: { colour: 'red' } }, { value: null }, { approved: false, message: 'Closed' }]);
    // A phone from before views approves it as a permission card: refused in words it shows.
    expect((await post({ approved: true })).json().error).toMatch(/waiting for an answer from its page/);
    expect((await post({})).statusCode).toBe(400);
    expect((await post({ value: 'x'.repeat(VIEW_SEND_MAX_BYTES) })).json()).toEqual({ error: 'value_too_large' });
    // Measured in UTF-8 bytes: fewer characters than the bound, more bytes.
    expect((await post({ value: 'é'.repeat(VIEW_SEND_MAX_BYTES / 2) })).json()).toEqual({ error: 'value_too_large' });
    expect(answered).toHaveLength(3);
  });

  it('answers a waiting view by its own id while a permission is shown in front of it', async () => {
    const { app, runner } = makeApp();
    const answered: any[] = [];
    runner.pendingDecision = (id: string) =>
      id === 's1' ? { id: 'toolu_bash', kind: 'permission', input: {}, createdAt: 2 } : null;
    runner.waitingView = (id: string) =>
      id === 's1' ? { id: 'toolu_w', kind: 'view', input: { viewId: 'toolu_w', title: 'Pick' }, createdAt: 1 } : null;
    runner.answerDecision = ((_id: string, decisionId: string, answer: unknown) => {
      answered.push([decisionId, answer]);
      return true;
    });
    const post = (decisionId: string, payload: unknown) =>
      app.inject({ method: 'POST', url: `/api/sessions/s1/decision/${decisionId}`, payload: payload as any });
    expect(res200(await post('toolu_w', { value: 'red' }))).toEqual({ ok: true });
    expect(res200(await post('toolu_bash', { approved: true }))).toEqual({ ok: true });
    expect((await post('toolu_nope', { approved: true })).statusCode).toBe(404);
    expect(answered).toEqual([['toolu_w', { value: 'red' }], ['toolu_bash', { approved: true }]]);
  });

  it('saves only a CDN host list that reads back as it was written', async () => {
    const { app, settings } = makeApp();
    const patch = (value: string) => app.inject({ method: 'PATCH', url: '/api/settings', payload: { [VIEWS_CDN_HOSTS_KEY]: value } });
    const good = JSON.stringify([{ host: 'cdn.example.com', addedAt: 1 }]);
    expect((await patch(good)).statusCode).toBe(200);
    expect(settings.get(VIEWS_CDN_HOSTS_KEY)).toBe(good);
    expect((await patch('[]')).statusCode).toBe(200);
    for (const bad of ['nope', '{}', JSON.stringify([{ host: 'https://cdn.example.com', addedAt: 1 }]), JSON.stringify([{ host: 'unpkg.com', addedAt: 1 }])]) {
      expect((await patch(bad)).json()).toEqual({ error: 'invalid_cdn_hosts' });
    }
    expect(settings.get(VIEWS_CDN_HOSTS_KEY)).toBe('[]');
  });
});

// Spec 2026-11-29-fork-and-handoff-design.
describe('fork and handoff', () => {
  function forkDeps(over: Partial<NonNullable<RouteContext['fork']>> = {}) {
    const handoffs: any[] = [];
    const fork: NonNullable<RouteContext['fork']> = {
      writeHandoff: async (id, o) => { handoffs.push({ id, ...o }); return { ok: true, text: 'HANDOFF TEXT' }; },
      staging: new TranscriptStaging(makeTmpDir('fork-in')),
      ...over,
    };
    return { fork, handoffs };
  }
  /** The switch on, and s1 a session Orbital runs (the suite's is a terminal's). */
  async function enable(app: FastifyInstance, db: OrbitalDb) {
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { fork_enabled: 'true' } });
    db.update(sessions).set({ source: 'web' }).where(eq(sessions.id, 's1')).run();
  }
  const row = (db: OrbitalDb, id: string) => db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;

  it('is refused while the Labs switch is off, whoever asks', async () => {
    const { fork } = forkDeps();
    const { app } = makeApp({ fork });
    const off = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'fork' } });
    expect(off.statusCode).toBe(403);
    const member = await app.inject({
      method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'fork' }, headers: { [DEVICE_HEADER]: 'dev-b' },
    });
    expect(member.statusCode).toBe(403);
  });

  it('forks: a resume with forkSession, a new id, the original left running, its tags carried, the row Orbital\'s own', async () => {
    const { fork } = forkDeps();
    const { app, startCalls, runner, db } = makeApp({ fork });
    const stopped: string[] = [];
    (runner as any).stop = async (id: string) => { stopped.push(id); };
    await enable(app, db);
    // The indexer may get to the fork's file first, and writes a terminal's row.
    db.insert(sessions).values({ id: 'web-9', projectDir: 'p', cwd: '/w/x', title: '', lastAt: 1, source: 'terminal' }).run();
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'fork', note: 'try plan B' } });
    expect(res200(res)).toMatchObject({ ok: true, sessionId: 'web-9' });
    expect(startCalls).toEqual([expect.objectContaining({ resume: 's1', forkSession: true, cwd: '/w/x', permissionMode: 'acceptEdits' })]);
    expect(startCalls[0].prompt).toContain('fork');
    expect(startCalls[0].prompt).toContain('try plan B');
    expect(stopped).toEqual([]);
    expect(row(db, 'web-9')).toMatchObject({ source: 'web', permission_mode: 'acceptEdits' });
    const created = (await app.inject({ method: 'GET', url: '/api/sessions/web-9' })).json().session;
    expect(created.tagIds).toEqual([10]);
  });

  it('forks a terminal session, but will not hand one off', async () => {
    const { fork } = forkDeps();
    const { app, db } = makeApp({ fork });
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { fork_enabled: 'true' } });
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'fork' } })).statusCode).toBe(200);
    const handoff = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff' } });
    expect(handoff.statusCode).toBe(409);
    expect(row(db, 's1').ended_at).toBeNull();
  });

  it('hands off: the helper writes the handoff, a fresh session starts with it, the original ends', async () => {
    const { fork, handoffs } = forkDeps();
    const { app, startCalls, db } = makeApp({ fork });
    await enable(app, db);
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff', note: 'then ship it' } });
    expect(res200(res)).toMatchObject({ ok: true, sessionId: 'web-9', originalEnded: true });
    expect(handoffs).toEqual([expect.objectContaining({ id: 's1', cwd: '/w/x' })]);
    expect(startCalls[0].resume).toBeUndefined();
    expect(startCalls[0].prompt).toContain('HANDOFF TEXT');
    expect(startCalls[0].prompt).toContain('then ship it');
    expect(row(db, 's1').ended_at).not.toBeNull();
  });

  it('a failed handoff starts nothing and ends nothing', async () => {
    const { fork } = forkDeps({ writeHandoff: async () => ({ ok: false, error: 'boom' }) });
    const { app, startCalls, db } = makeApp({ fork });
    await enable(app, db);
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff' } });
    expect(res.statusCode).toBe(502);
    expect(startCalls).toEqual([]);
    expect(row(db, 's1').ended_at).toBeNull();
  });

  it('a handoff whose original cannot be ended still answers the new session, and says so', async () => {
    const { fork } = forkDeps();
    const { app, runner, db, errors } = makeApp({ fork });
    (runner as any).stopAndWait = async () => { throw new Error('stuck'); };
    (runner as any).stop = async () => { throw new Error('stuck'); };
    await enable(app, db);
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff' } });
    expect(res200(res)).toMatchObject({ sessionId: 'web-9', originalEnded: false });
    expect(errors.list({}).errors.map((e) => e.kind)).toContain('handoff_failed');
  });

  it('a session handing itself off brings its own handoff and is not ended', async () => {
    const { fork, handoffs } = forkDeps();
    const { app, db } = makeApp({ fork });
    await enable(app, db);
    const bare = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff', caller: true } });
    expect(bare.statusCode).toBe(400);
    const res = await app.inject({
      method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff', caller: true, summary: 'MY OWN' },
    });
    expect(res200(res)).toMatchObject({ originalEnded: false });
    expect(handoffs).toEqual([]);
    expect(row(db, 's1').ended_at).toBeNull();
  });

  it('over a channel, targets only this device or the asker', async () => {
    const spawned: any[] = [];
    const { fork } = forkDeps();
    const { app, db } = makeApp({
      fork, spawnOnMember: async (machine, body) => { spawned.push({ machine, body }); return { status: 200, body: { sessionId: 'there-1' } }; },
    });
    await enable(app, db);
    const third = await app.inject({
      method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff', to: 'dev-c' }, headers: { [DEVICE_HEADER]: 'dev-b' },
    });
    expect(third.statusCode).toBe(400);
    expect(third.json().error).toBe('not_forwarded');
    const back = await app.inject({
      method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff', to: 'dev-b', cwd: '/there' }, headers: { [DEVICE_HEADER]: 'dev-b' },
    });
    expect(res200(back)).toMatchObject({ sessionId: 'there-1', machine: 'dev-b' });
    expect(spawned).toEqual([expect.objectContaining({ machine: 'dev-b', body: expect.objectContaining({ cwd: '/there', requireDirectory: true }) })]);
    expect(spawned[0].body.prompt).toContain('another machine');
  });

  it('asks a member whether it can run the session before the handoff is written', async () => {
    const { fork, handoffs } = forkDeps({ memberRefuses: async () => ({ status: 422, body: { error: 'provider_unavailable' } }) });
    const spawnOnMember = vi.fn(async () => ({ status: 200, body: { sessionId: 'there-1' } }));
    const { app, db } = makeApp({ fork, spawnOnMember });
    await enable(app, db);
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'handoff', to: 'dev-b', cwd: '/there' } });
    expect([res.statusCode, res.json().error]).toEqual([422, 'provider_unavailable']);
    expect(handoffs).toEqual([]);
    expect(spawnOnMember).not.toHaveBeenCalled();
    expect(row(db, 's1').ended_at).toBeNull();
  });

  it('a fork to a member sends the transcript itself, found on disk before the indexer has seen it', async () => {
    const sent: any[] = [];
    const { fork } = forkDeps({
      forkOnMember: async (machine, transcript, body) => {
        sent.push({ machine, bytes: Buffer.from(transcript).toString(), body });
        return { status: 200, body: { ok: true, sessionId: 'there-2' } };
      },
    });
    const { app, db, claudeDir } = makeApp({ fork });
    await enable(app, db);
    // Not indexed yet: no project folder on the row, the file already in one.
    db.update(sessions).set({ projectDir: '' }).where(eq(sessions.id, 's1')).run();
    mkdirSync(join(claudeDir, 'projects', 'p'), { recursive: true });
    writeFileSync(join(claudeDir, 'projects', 'p', 's1.jsonl'), '{"type":"user","sessionId":"s1"}\n');
    const res = await app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'fork', to: 'dev-b', cwd: '/there' } });
    expect(res200(res)).toMatchObject({ sessionId: 'there-2', machine: 'dev-b' });
    expect(sent).toEqual([expect.objectContaining({ machine: 'dev-b', bytes: expect.stringContaining('"sessionId":"s1"') })]);
    expect(sent[0].body).toMatchObject({ sourceId: 's1', cwd: '/there', permissionMode: 'acceptEdits' });
  });

  it('fork-in answers only a member, and only a transcript staged for the session it names', async () => {
    const { fork } = forkDeps();
    const { app } = makeApp({ fork });
    const cwd = makeTmpDir('fork-cwd');
    const body = { ref: 'a'.repeat(64) + '.jsonl', sourceId: 's9', cwd, prompt: 'hi', permissionMode: 'plan' };
    expect((await app.inject({ method: 'POST', url: '/api/sessions/fork-in', payload: body })).statusCode).toBe(403);
    const member = { [DEVICE_HEADER]: 'dev-b' };
    expect((await app.inject({ method: 'POST', url: '/api/sessions/fork-in', payload: body, headers: member })).statusCode).toBe(404);
    const { ref } = fork.staging.stage(Buffer.from('{"type":"user","sessionId":"other"}\n'))!;
    const wrong = await app.inject({ method: 'POST', url: '/api/sessions/fork-in', payload: { ...body, ref }, headers: member });
    expect(wrong.statusCode).toBe(400);
  });
});

// Spec 2026-12-12-session-notes-design.
describe('session notes', () => {
  async function withNotes() {
    const made = makeApp({ notes: true });
    await made.app.inject({ method: 'PATCH', url: '/api/settings', payload: { [SESSION_NOTES_ENABLED_KEY]: 'true' } });
    const add = (id: string, title: string) => readNoteResult(made.notes!.add(id, { title, body: `body of ${title}`, asked: true }).text)!.id;
    return { ...made, add };
  }

  it('lists a session\'s notes newest first and carries their count on the session', async () => {
    const { app, add } = await withNotes();
    add('s1', 'Deploy steps');
    add('s1', 'Where the logs are');
    const body = res200(await app.inject({ method: 'GET', url: '/api/sessions/s1/notes' }));
    expect(body.notes.map((n: { title: string }) => n.title)).toEqual(['Where the logs are', 'Deploy steps']);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s1' })).json().session.noteCount).toBe(2);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s2' })).json().session.noteCount).toBeNull();
    expect((await app.inject({ method: 'GET', url: '/api/sessions/nope/notes' })).statusCode).toBe(404);
  });

  it('deletes a note as a mark the list still carries, restores it, tells the open clients, and 404s another session\'s', async () => {
    const { app, add, hub } = await withNotes();
    const a = add('s1', 'Keep');
    const b = add('s1', 'Drop');
    const events = subscribeFake(hub, 'session:s1');
    expect((await app.inject({ method: 'DELETE', url: `/api/sessions/s2/notes/${b}` })).statusCode).toBe(404);
    expect(res200(await app.inject({ method: 'DELETE', url: `/api/sessions/s1/notes/${b}` }))).toEqual({ ok: true });
    expect(events).toEqual([expect.objectContaining({ event: NOTES_EVENT })]);
    let notes = res200(await app.inject({ method: 'GET', url: '/api/sessions/s1/notes' })).notes as { id: string; deletedAt: number | null }[];
    expect(notes.map((n) => [n.id, n.deletedAt !== null])).toEqual([[b, true], [a, false]]);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s1' })).json().session.noteCount).toBe(1);

    expect((await app.inject({ method: 'POST', url: `/api/sessions/s2/notes/${b}/restore` })).statusCode).toBe(404);
    expect(res200(await app.inject({ method: 'POST', url: `/api/sessions/s1/notes/${b}/restore` }))).toEqual({ ok: true });
    notes = res200(await app.inject({ method: 'GET', url: '/api/sessions/s1/notes' })).notes;
    expect(notes.every((n) => n.deletedAt === null)).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s1' })).json().session.noteCount).toBe(2);
  });

  it('answers 403 session_notes_disabled while the Labs switch is off, keeping the notes', async () => {
    const { app, add } = await withNotes();
    const a = add('s1', 'Hidden');
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { [SESSION_NOTES_ENABLED_KEY]: 'false' } });
    const get = await app.inject({ method: 'GET', url: '/api/sessions/s1/notes' });
    expect(get.statusCode).toBe(403);
    expect(get.json()).toEqual({ error: 'session_notes_disabled' });
    expect((await app.inject({ method: 'DELETE', url: `/api/sessions/s1/notes/${a}` })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/sessions/s1/notes/${a}/restore` })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s1' })).json().session.noteCount).toBeNull();
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { [SESSION_NOTES_ENABLED_KEY]: 'true' } });
    expect(res200(await app.inject({ method: 'GET', url: '/api/sessions/s1/notes' })).notes).toHaveLength(1);
  });

  it('copies the standing notes to the new session of a Clear before it starts', async () => {
    const { app, add, db, notes, runner } = await withNotes();
    db.update(sessions).set({ source: 'web' }).where(eq(sessions.id, 's1')).run();
    add('s1', 'Carried');
    const gone = add('s1', 'Deleted by the user');
    notes!.deleteByUser('s1', gone);
    let atStart: string[] = [];
    runner.start = async (body: any) => {
      atStart = notes!.list(body.sessionId).map((n) => n.title);
      return body.sessionId;
    };
    const res = res200(await app.inject({ method: 'POST', url: '/api/sessions/s1/clear', payload: { startNew: true } }));
    expect(atStart).toEqual(['Carried']);
    expect(notes!.list(res.sessionId).map((n) => n.title)).toEqual(['Carried']);
  });

  it('copies the notes to a fork on this device before its first turn, and takes them back when it fails to start', async () => {
    const fork: NonNullable<RouteContext['fork']> = {
      writeHandoff: async () => ({ ok: true, text: 'HANDOFF TEXT' }),
      staging: new TranscriptStaging(makeTmpDir('fork-in')),
    };
    const made = makeApp({ notes: true, fork });
    await made.app.inject({ method: 'PATCH', url: '/api/settings', payload: { [SESSION_NOTES_ENABLED_KEY]: 'true', fork_enabled: 'true' } });
    made.db.update(sessions).set({ source: 'web' }).where(eq(sessions.id, 's1')).run();
    made.notes!.add('s1', { title: 'Forked along', body: 'b', asked: false });
    let atStart: string[] = [];
    made.runner.start = async (body: any) => {
      atStart = made.notes!.list(body.sessionId).map((n) => n.title);
      return body.sessionId;
    };
    const res = res200(await made.app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'fork' } }));
    expect(atStart).toEqual(['Forked along']);
    expect(made.notes!.list(res.sessionId).map((n) => n.title)).toEqual(['Forked along']);
    expect(made.notes!.list('s1')).toHaveLength(1);

    let pinned = '';
    made.runner.start = async (body: any) => {
      pinned = body.sessionId;
      throw new Error('spawn failed');
    };
    await made.app.inject({ method: 'POST', url: '/api/sessions/s1/fork', payload: { mode: 'fork' } });
    expect(pinned).not.toBe('');
    expect(made.notes!.list(pinned, { withDeleted: true })).toEqual([]);
  });
});
