/**
 * Standing agents (spec 2027-01-02-standing-agents-design): who is due, the
 * rounds that run, and what they leave. A round is a session this service
 * starts and ends (adr a-standing-agent-works-in-rounds); it is stored before
 * anything else happens, so a server that stops in the middle of one closes it
 * at the next start.
 */

import { randomUUID } from 'node:crypto';
import {
  checkDraft, withDefaults, type StandingAgent, type StandingDraft, type StandingProposal, type StandingResult, type StandingState,
  type StandingView,
} from '@orbital/shared/standing';
import { REPORT_REMINDER, roundPrompt } from './prompt.js';
import type { RoundBounds } from './rules.js';
import { nextDue } from './schedule.js';
import type { StandingStore, StoredAgent, StoredProposal, StoredRound } from './store.js';

/** At most so many rounds at once on a device, of different agents. */
export const ROUNDS_AT_ONCE = 2;
const TICK_MS = 60_000;
/** A gap between two looks longer than this is the computer asleep, not work. */
const GAP_MAX_MS = 2 * TICK_MS;
/** How many of the last rounds the next one reads, and how many decide how long an idle one waits. */
const ROUNDS_TOLD = 10;
const MINUTE = 60_000;
const WORDS_MAX = 300;
const TITLE_MAX = 200;
const TEXT_MAX = 20_000;

export class StandingRefusal extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export type Report =
  | { kind: 'result'; title: string; text: string; url?: string }
  | { kind: 'done'; words: string; notes?: string };

/** What goes out on the `standing` topic. */
export type StandingFrame =
  | { event: 'upsert'; agent: StandingAgent }
  | { event: 'remove'; id: string }
  /** A result came and its agent tells the user. */
  | { event: 'result'; agent: StandingAgent; result: StandingResult }
  | { event: 'proposal'; proposal: StandingProposal };

/** What only the routes can do: they own the one way into a session. */
export type StandingHost = Pick<StandingDeps, 'addTree' | 'launch' | 'end' | 'tell'>;

export interface StandingDeps {
  store: StandingStore;
  isEnabled(): boolean;
  now(): number;
  deviceId(): string;
  folderExists(cwd: string): boolean;
  /** Makes a worktree of its own on a new branch; null outside a repository. `cwd` is where in it the round works. */
  addTree(cwd: string, branch: string, sessionId: string): Promise<{ tree: string; branch: string; cwd: string } | null>;
  /** Takes the worktree away; the branch stays when something was done on it. */
  dropTree(tree: string, branch: string): Promise<void>;
  launch(o: { sessionId: string; cwd: string; prompt: string; claudeDirId: number; model: string | null }): Promise<unknown>;
  say(sessionId: string, text: string): void;
  /** Ends the round's session for good. */
  end(sessionId: string): Promise<void>;
  /** Whether something the session started still works. */
  busy(sessionId: string): boolean;
  /** What is left in each window of the account, in per cent, and when it comes back; null for an account Orbital does not track, [] when it has no reading yet. */
  windowsLeft(claudeDirId: number): { percent: number; resetsAt: number | null }[] | null;
  /** Reads the account's limits again, and does not reject. */
  refreshLimits(claudeDirId: number): Promise<void>;
  /** Each round's folder of shims and the bounds its check reads. */
  shims: {
    make(sessionId: string, bounds: RoundBounds): string;
    narrow(dir: string, bounds: RoundBounds): void;
    remove(dir: string): void;
    sweep(): void;
  };
  /** Orbital's own token file and port: what a round's check refuses to reach. */
  orbital: { port: number | null; tokenPath: string | null };
  /** Why nothing can run on a profile, in a sentence; null when it can. */
  cannotRunOn(claudeDirId: number): string | null;
  /** The answer to a proposal, as a message to the session that made it. */
  tell(sessionId: string, brief: string, text: string): void;
  publish(frame: StandingFrame): void;
  onError(err: unknown, during: string, sessionId?: string): void;
}

/** A round at work in this process. */
interface Running {
  round: StoredRound;
  /** Asked once for its last report. */
  reminded: boolean;
  /** What it said at the end, once it did. */
  words: string | null;
  left: boolean;
  /** It is being closed: nothing it still says counts. */
  closing: Promise<void> | null;
  /** Its bounds as they were at its start: a tool the user takes away later is refused at once, and nothing is added. */
  bounds: RoundBounds;
  /** Its folder of shims, once it has one. */
  shims: string | null;
  /** Its worktree and branch, once it has them, and until they are taken away. */
  tree: string | null;
  branch: string | null;
  /** Time it worked, and when that was last counted. */
  worked: number;
  counted: number;
  /** A cleanup in progress, so that two of them never run at once. */
  clearing: Promise<void> | null;
}

/** The reason a round cannot start, for the user or for the clock. */
type Blocked = 'paused' | 'working' | 'folder' | 'limit' | 'profile' | 'waiting' | 'busy' | 'gone' | 'not due';

const branchSlug = (name: string): string =>
  name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'work';

function stamp(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
}

const asDraft = ({ id: _i, createdAt: _c, updatedAt: _u, openedAt: _o, notes: _n, pausedAt: _p, scheduledAt: _s, ...draft }: StoredAgent): StandingDraft => draft;
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export class StandingService {
  private readonly running = new Map<string, Running>();
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private again = false;
  /** Every round's session this process knew of: frames about one are asked for all the time. */
  private sessionIds: Set<string> | null = null;
  /** The state each agent was last sent, so that a change nothing caused is still sent. */
  private readonly shown = new Map<string, string>();
  /** Sessions of rounds already ended, so that a second cleanup does not end them again. */
  private readonly ended = new Set<string>();

  constructor(private readonly deps: StandingDeps) {}

  useHost(host: StandingHost): void {
    Object.assign(this.deps, host);
  }

  /** Closes what the last run of the server left open, clears what it left behind, and starts the clock. */
  start(): void {
    const rounds = new Map<string, StoredRound>();
    for (const round of this.deps.store.openRounds()) {
      this.deps.store.endRound(round.id, 'cut_off', 'Orbital stopped while it worked', this.deps.now());
      rounds.set(round.id, round);
    }
    for (const round of this.deps.store.withTrees()) rounds.set(round.id, round);
    this.deps.shims.sweep();
    for (const round of rounds.values()) void this.clear(this.orphan(round));
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
    void this.tick();
  }

  /** The server stops. Rounds stay open in the database, and the next start closes them. */
  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ── What the user sees and decides ────────────────────────────────────

  list(): StandingAgent[] {
    return this.deps.store.agents().map((agent) => this.shape(agent));
  }

  get(id: string): StandingAgent | null {
    const agent = this.deps.store.agent(id);
    return agent && this.shape(agent);
  }

  view(id: string, opts: { before?: number; limit?: number } = {}): StandingView {
    const agent = this.shape(this.found(id));
    const limit = opts.limit ?? 30;
    const rounds = this.deps.store.rounds(id, { before: opts.before, limit: limit + 1 });
    return {
      agent,
      results: this.deps.store.results(id, { open: true }),
      rounds: rounds.slice(0, limit).map(({ tree: _tree, ...round }) => ({ ...round, results: this.deps.store.resultsOf(round.id) })),
      more: rounds.length > limit,
    };
  }

  create(draft: Partial<StandingDraft>): StandingAgent {
    this.on();
    const agent = this.deps.store.create(this.checked(withDefaults(draft)), this.deps.now());
    return this.changed(agent.id);
  }

  change(id: string, draft: Partial<StandingDraft>): StandingAgent {
    const was = this.found(id);
    const next = this.checked(withDefaults({ ...asDraft(was), ...draft }));
    this.deps.store.update(id, next, this.deps.now());
    if (!sameJson([next.wakes, next.hours], [was.wakes, was.hours])) this.deps.store.setScheduled(id, this.deps.now());
    const run = this.running.get(id);
    if (run?.shims) this.deps.shims.narrow(run.shims, this.boundsFor(this.found(id), run));
    return this.changed(id);
  }

  async pause(id: string): Promise<void> {
    this.found(id);
    this.deps.store.setPaused(id, true, this.deps.now());
    await this.cut(id, 'Paused by you');
    this.changed(id);
  }

  resume(id: string): void {
    this.found(id);
    this.deps.store.setPaused(id, false, this.deps.now());
    // Its schedule counts from now: the wakings it missed while paused are not owed.
    this.deps.store.setScheduled(id, this.deps.now());
    this.changed(id);
  }

  async delete(id: string): Promise<void> {
    this.found(id);
    // Paused first: nothing may start one while the round is being ended.
    this.deps.store.setPaused(id, true, this.deps.now());
    await this.cut(id, 'Deleted');
    this.deps.store.delete(id);
    this.shown.delete(id);
    this.deps.publish({ event: 'remove', id });
  }

  /** A round by hand: whatever its hours and its schedule say, and however much waits. */
  async runNow(id: string): Promise<void> {
    this.on();
    this.found(id);
    const blocked = await this.begin(id, true);
    if (blocked) throw refusalOf(blocked, this.deps.store.agent(id)?.claudeDirId, (claudeDirId) => this.deps.cannotRunOn(claudeDirId));
  }

  seen(resultId: string): void {
    const agentId = this.deps.store.seen(resultId, this.deps.now());
    if (!agentId) throw new StandingRefusal('There is no such result.', 'not_found');
    this.changed(agentId);
  }

  opened(id: string): void {
    this.found(id);
    this.deps.store.opened(id, this.deps.now());
    this.deps.publish({ event: 'upsert', agent: this.get(id)! });
  }

  // ── Made in words ─────────────────────────────────────────────────────

  /** A session proposes an agent, or a change of one. Nothing is made until the user answers. */
  propose(sessionId: string, said: string, draft: Partial<StandingDraft>, agentId: string | null): StandingProposal {
    this.on();
    if (this.isRound(sessionId)) throw new StandingRefusal('A standing agent does not make or change one.', 'users_only');
    const target = agentId === null ? null : this.found(agentId);
    const was = target && asDraft(target);
    const whole = this.checked(withDefaults({ ...(was ?? {}), ...draft }));
    const proposal = this.deps.store.addProposal({ sessionId, said: said.trim(), draft: whole, agentId, was }, this.deps.now());
    this.deps.publish({ event: 'proposal', proposal });
    return proposal;
  }

  proposal(id: string): StoredProposal | null {
    return this.deps.store.proposal(id);
  }

  /**
   * The user's answer; `draft` is the proposal as they edited it. A change
   * applies only the parts the proposal changed, so what the user tightened
   * since it was proposed stays as they left it.
   */
  answer(id: string, { approved, draft }: { approved: boolean; draft?: Partial<StandingDraft> }): StandingAgent | null {
    this.on();
    const proposal = this.deps.store.proposal(id);
    if (!proposal) throw new StandingRefusal('There is no such proposal.', 'not_found');
    if (proposal.state !== 'pending') throw new StandingRefusal('This proposal was answered already.', 'answered');
    const final = approved ? this.checked(withDefaults({ ...proposal.draft, ...draft })) : proposal.draft;
    let agent: StandingAgent | null = null;
    if (approved) {
      if (proposal.agentId === null) {
        agent = this.create(final);
      } else {
        const was: Partial<StandingDraft> = proposal.was ?? {};
        const changed = Object.fromEntries((Object.keys(final) as (keyof StandingDraft)[])
          .filter((key) => !sameJson(final[key], was[key])).map((key) => [key, final[key]]));
        agent = this.change(proposal.agentId, changed);
      }
    }
    this.deps.store.answerProposal(id, approved ? 'approved' : 'declined', final, this.deps.now());
    this.deps.publish({ event: 'proposal', proposal: this.deps.store.proposal(id)! });
    const edited = approved && !sameJson(final, proposal.draft);
    this.deps.tell(proposal.sessionId, !agent ? 'Not wanted' : proposal.agentId === null ? `${agent.name} is set up` : `${agent.name} is changed`, !agent
      ? 'The user does not want this standing agent. Do not propose it again unless they ask.' : `The user ${edited ? 'changed the proposal and approved it' : 'approved it'}. The standing agent "${agent.name}" ${proposal.agentId === null ? 'is set up' : 'is changed'}. Tell them in one sentence when it works next.`);
    return agent;
  }

  // ── What a round says ─────────────────────────────────────────────────

  isRound(sessionId: string): boolean {
    this.sessionIds ??= new Set(this.deps.store.roundSessions());
    return this.sessionIds.has(sessionId);
  }

  /**
   * What a round's check holds it to: its branch and tools as they were at its
   * start, and no tool the user has since taken away. Nothing of a round that
   * is not running.
   */
  boundsOf(sessionId: string): RoundBounds {
    const found = this.at(sessionId);
    return found ? this.boundsFor(found.agent, found.run) : { branch: null, may: [], orbital: this.deps.orbital };
  }

  /** The folder of shims of a round at work, for its session's shell. */
  shimDirOf(sessionId: string): string | null {
    return this.at(sessionId)?.run.shims ?? null;
  }

  private boundsFor(agent: StoredAgent, run: Running): RoundBounds {
    return { branch: run.bounds.branch, may: run.bounds.may.filter((tool) => agent.may.includes(tool)), orbital: run.bounds.orbital };
  }

  /** `standing_report`. Each is kept at once, so a round cut off loses only what it had not said. */
  report(sessionId: string, report: Report): string {
    const found = this.at(sessionId);
    if (!found || found.run.closing) throw new StandingRefusal('This round is over.', 'over');
    const { agent, run } = found;
    if (report.kind === 'done') {
      run.words = report.words.trim().slice(0, WORDS_MAX);
      if (report.notes !== undefined) this.deps.store.setNotes(agent.id, report.notes.trim());
      return 'The round is closed. End your turn now.';
    }
    const title = report.title.trim().slice(0, TITLE_MAX);
    if (title === '') throw new StandingRefusal('A result needs a title.', 'invalid');
    const result = this.deps.store.addResult(
      run.round.id, { title, text: report.text.trim().slice(0, TEXT_MAX), url: linkOf(report.url) }, this.deps.now(),
    );
    run.left = true;
    const shaped = this.changed(agent.id);
    if (agent.notify) this.deps.publish({ event: 'result', agent: shaped, result });
    return this.limitOf(agent) ? 'Kept. The user\'s limit is close: finish what you are at and close the round.' : 'Kept.';
  }

  /** The round's turn is over, and so is the round unless something it started still works. */
  turnEnded(sessionId: string): void {
    const found = this.at(sessionId);
    if (!found || found.run.closing) return;
    const { run } = found;
    if (run.words !== null) {
      void this.finish(run, run.left ? 'left' : 'nothing', run.words);
      return;
    }
    if (this.deps.busy(sessionId)) return;
    if (run.reminded) {
      void this.finish(run, 'cut_off', 'It ended without saying what came of it');
      return;
    }
    run.reminded = true;
    try {
      this.deps.say(sessionId, REPORT_REMINDER);
    } catch {
      void this.finish(run, 'cut_off', 'It ended without saying what came of it');
    }
  }

  /** The round cannot go on: its agent is gone, or the limit stopped it. */
  stopped(sessionId: string, words: string): void {
    const found = this.at(sessionId);
    if (found && !found.run.closing) void this.finish(found.run, found.run.words === null ? 'cut_off' : found.run.left ? 'left' : 'nothing', found.run.words ?? words);
  }

  // ── The clock ─────────────────────────────────────────────────────────

  /** Looks at every agent: ends what ran too long and starts who is due. Asked for again while it runs, it runs once more. */
  async tick(): Promise<void> {
    if (this.ticking) {
      this.again = true;
      return this.ticking;
    }
    this.ticking = (async () => {
      do {
        this.again = false;
        await this.round();
      } while (this.again);
    })().catch((err: unknown) => this.deps.onError(err, 'waking standing agents')).finally(() => { this.ticking = null; });
    return this.ticking;
  }

  private async round(): Promise<void> {
    const on = this.deps.isEnabled();
    const now = this.deps.now();
    for (const [agentId, run] of this.running) {
      // Only the time since the last look, and never a gap longer than a look: the computer asleep is not work.
      run.worked += Math.min(Math.max(0, now - run.counted), GAP_MAX_MS);
      run.counted = now;
      const agent = this.deps.store.agent(agentId);
      if (!on) await this.finish(run, 'cut_off', 'Standing agents were switched off');
      else if (agent && run.worked > agent.roundMinutes * MINUTE) await this.finish(run, 'cut_off', `Stopped after ${agent.roundMinutes} minutes`);
    }
    if (on) {
      for (const agent of this.deps.store.agents()) {
        if (this.running.size >= ROUNDS_AT_ONCE) break;
        const state = this.stateOf(agent);
        if (state.kind === 'asleep' && state.nextAt !== null && state.nextAt <= now) await this.begin(agent.id, false);
      }
    }
    this.publishStates();
  }

  /** Sends an agent's state when it differs from the one last sent: a limit that came, or one that went, is shown at once. */
  private publishStates(): void {
    for (const agent of this.deps.store.agents()) {
      const key = JSON.stringify(this.stateOf(agent));
      if (this.shown.get(agent.id) === key) continue;
      this.shown.set(agent.id, key);
      this.deps.publish({ event: 'upsert', agent: this.get(agent.id)! });
    }
  }

  /**
   * Starts a round. Asks the limits first, then looks at the agent again, since
   * it may have been paused, deleted or held while that was read. Returns why it
   * did not start, or null when it did.
   */
  private async begin(id: string, byHand: boolean): Promise<Blocked | null> {
    if (this.running.has(id) || this.running.size >= ROUNDS_AT_ONCE) return this.running.has(id) ? 'working' : 'busy';
    const claimed = this.deps.store.agent(id);
    if (!claimed) return 'gone';
    await this.deps.refreshLimits(claimed.claudeDirId);
    const agent = this.deps.store.agent(id);
    if (!agent) return 'gone';
    if (this.running.has(id)) return 'working';
    if (this.running.size >= ROUNDS_AT_ONCE) return 'busy';
    const blocked = this.blockedBy(agent, byHand);
    if (blocked) return blocked;

    const { store } = this.deps;
    const sessionId = randomUUID();
    const before = store.rounds(agent.id, { limit: ROUNDS_TOLD });
    const now = this.deps.now();
    const run: Running = {
      round: store.beginRound(agent.id, sessionId, this.deps.deviceId(), now), reminded: false, words: null, left: false, closing: null,
      bounds: { branch: null, may: [...agent.may], orbital: this.deps.orbital }, shims: null, tree: null, branch: null,
      worked: 0, counted: now, clearing: null,
    };
    this.running.set(agent.id, run);
    this.sessionIds?.add(sessionId);
    this.deps.publish({ event: 'upsert', agent: this.get(agent.id)! });
    try {
      const made = await this.deps.addTree(agent.cwd, `agent/${branchSlug(agent.name)}/${stamp(now)}`, sessionId);
      if (made) {
        store.setTree(run.round.id, made.branch, made.tree);
        run.round = { ...run.round, branch: made.branch, tree: made.tree };
        run.tree = made.tree;
        run.branch = made.branch;
        run.bounds.branch = made.branch;
      }
      // Paused, deleted or switched off while its worktree was made: the worktree goes too.
      if (run.closing) {
        await this.clear(run);
        return null;
      }
      run.shims = this.deps.shims.make(sessionId, run.bounds);
      await this.deps.launch({
        sessionId, cwd: made?.cwd ?? agent.cwd, claudeDirId: agent.claudeDirId, model: agent.model,
        prompt: roundPrompt(agent, { results: store.results(agent.id, { open: true }), rounds: before, branch: made?.branch ?? null }),
      });
      if (run.closing) await this.clear(run);
      return null;
    } catch (err) {
      this.deps.onError(err, 'starting a round of a standing agent', sessionId);
      await this.finish(run, 'cut_off', `It did not start: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Why an agent may not start a round now; null when it may. */
  private blockedBy(agent: StoredAgent, byHand: boolean): Blocked | null {
    const state = this.stateOf(agent);
    if (state.kind === 'paused') return 'paused';
    if (state.kind === 'working') return 'working';
    if (state.kind === 'held' && state.why !== 'waiting') return state.why;
    if (byHand) return null;
    if (state.kind !== 'asleep' || state.nextAt === null || state.nextAt > this.deps.now()) return 'not due';
    return null;
  }

  /** Ends the agent's round, if it has one. */
  private async cut(agentId: string, words: string): Promise<void> {
    const run = this.running.get(agentId);
    if (run) await this.finish(run, 'cut_off', words);
  }

  private finish(run: Running, end: 'left' | 'nothing' | 'cut_off', words: string): Promise<void> {
    if (run.closing) return run.closing;
    const close = async () => {
      const { agentId, id } = run.round;
      this.deps.store.endRound(id, end, words.slice(0, WORDS_MAX), this.deps.now());
      await this.clear(run);
      this.running.delete(agentId);
      const agent = this.get(agentId);
      if (agent) this.deps.publish({ event: 'upsert', agent });
      void this.tick();
    };
    // Said before anything is done: ending the session tells back at once that it stopped.
    let closed = () => {};
    run.closing = new Promise((resolve) => { closed = resolve; });
    return close().finally(closed);
  }

  /**
   * Takes away what a round left: its session ends, its worktree goes (kept,
   * and said in its record, when it holds unfinished work or is not on its
   * branch), and its folder of shims. One cleanup runs at a time; a later call
   * does what the first could not.
   */
  private clear(run: Running): Promise<void> {
    run.clearing ??= this.clearOnce(run).finally(() => { run.clearing = null; });
    return run.clearing;
  }

  private async clearOnce(run: Running): Promise<void> {
    const { round } = run;
    if (!this.ended.has(round.sessionId)) {
      try {
        await this.deps.end(round.sessionId);
        this.ended.add(round.sessionId);
      } catch (err) {
        this.deps.onError(err, 'clearing up after a round of a standing agent', round.sessionId);
      }
    }
    if (run.tree && run.branch) {
      try {
        await this.deps.dropTree(run.tree, run.branch);
        run.tree = null;
        this.deps.store.setTree(round.id, run.branch, null);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        this.deps.store.appendWords(round.id, `Left as it was: ${why}`);
        this.deps.onError(err, 'clearing up after a round of a standing agent', round.sessionId);
      }
    }
    if (run.shims) {
      this.deps.shims.remove(run.shims);
      run.shims = null;
    }
  }

  /** A round of an earlier run of the server, as far as its cleanup needs it. */
  private orphan(round: StoredRound): Running {
    return {
      round, reminded: true, words: round.words, left: false, closing: null,
      bounds: { branch: round.branch, may: [], orbital: this.deps.orbital }, shims: null, tree: round.tree, branch: round.branch,
      worked: 0, counted: this.deps.now(), clearing: null,
    };
  }

  // ── What follows from what is stored ──────────────────────────────────

  private stateOf(agent: StoredAgent): StandingState {
    const run = this.running.get(agent.id);
    if (run) return { kind: 'working', roundId: run.round.id, since: run.round.startedAt };
    if (agent.pausedAt !== null) return { kind: 'paused' };
    if (!this.deps.folderExists(agent.cwd)) return { kind: 'held', why: 'folder', until: null };
    if (this.deps.cannotRunOn(agent.claudeDirId)) return { kind: 'held', why: 'profile', until: null };
    const limit = this.limitOf(agent);
    if (limit) return { kind: 'held', why: 'limit', until: limit.resetsAt };
    if (this.deps.store.results(agent.id, { open: true }).length >= agent.mostWaiting) return { kind: 'held', why: 'waiting', until: null };
    const rounds = this.deps.store.rounds(agent.id);
    const idle = rounds.findIndex((round) => round.end === 'left');
    return { kind: 'asleep', nextAt: nextDue(agent, rounds[0] ?? null, idle === -1 ? rounds.length : idle, this.deps.now()) };
  }

  /**
   * Whether a window of the account holds the agent: each window is judged on
   * its own, and one whose reset has passed holds nothing. Null when it holds
   * none; with no reading at all, the agent waits for one.
   */
  private limitOf(agent: StandingDraft): { resetsAt: number | null } | null {
    const windows = this.deps.windowsLeft(agent.claudeDirId);
    if (windows === null) return null;
    if (windows.length === 0) return { resetsAt: null };
    const now = this.deps.now();
    const holding = windows.filter((w) => w.percent < agent.reserve && (w.resetsAt === null || w.resetsAt > now));
    if (holding.length === 0) return null;
    return { resetsAt: holding.some((w) => w.resetsAt === null) ? null : Math.max(...holding.map((w) => w.resetsAt!)) };
  }

  private shape(agent: StoredAgent): StandingAgent {
    const { pausedAt: _paused, scheduledAt: _scheduled, ...rest } = agent;
    const midnight = new Date(this.deps.now());
    midnight.setHours(0, 0, 0, 0);
    return {
      ...rest,
      state: this.stateOf(agent),
      waiting: this.deps.store.results(agent.id, { open: true }).length,
      since: this.deps.store.countSince(agent.id, agent.openedAt),
      today: this.deps.store.countSince(agent.id, midnight.getTime()).rounds,
    };
  }

  private at(sessionId: string): { agent: StoredAgent; run: Running } | null {
    for (const [agentId, run] of this.running) {
      if (run.round.sessionId !== sessionId) continue;
      const agent = this.deps.store.agent(agentId);
      return agent && { agent, run };
    }
    return null;
  }

  private changed(id: string): StandingAgent {
    const agent = this.get(id)!;
    this.deps.publish({ event: 'upsert', agent });
    void this.tick();
    return agent;
  }

  private found(id: string): StoredAgent {
    const agent = this.deps.store.agent(id);
    if (!agent) throw new StandingRefusal('There is no such standing agent.', 'not_found');
    return agent;
  }

  private checked(draft: StandingDraft): StandingDraft {
    const problem = checkDraft(draft) ?? this.deps.cannotRunOn(draft.claudeDirId);
    if (problem) throw new StandingRefusal(problem, 'invalid');
    return { ...draft, name: draft.name.trim(), mission: draft.mission.trim() };
  }

  private on(): void {
    if (!this.deps.isEnabled()) throw new StandingRefusal('Standing agents are switched off.', 'standing_off');
  }
}

/** The refusal a round that cannot start gives the user by hand. */
function refusalOf(blocked: Blocked, claudeDirId: number | undefined, cannotRunOn: (id: number) => string | null): StandingRefusal {
  switch (blocked) {
    case 'paused': return new StandingRefusal('It is paused. Resume it first.', 'paused');
    case 'working': return new StandingRefusal('It is at work already.', 'working');
    case 'folder': return new StandingRefusal('Its folder is not there.', 'folder');
    case 'limit': return new StandingRefusal('The limit is at the share it leaves you.', 'limit');
    case 'profile': return new StandingRefusal(cannotRunOn(claudeDirId ?? -1) ?? 'Its profile cannot run it.', 'profile');
    case 'busy': return new StandingRefusal(`${ROUNDS_AT_ONCE} agents work already. Try it when one is done.`, 'busy');
    case 'gone': return new StandingRefusal('There is no such standing agent.', 'not_found');
    default: return new StandingRefusal('It is not due.', 'not_due');
  }
}

/** Only a web address is a link; anything else an agent wrote there is dropped. */
function linkOf(url: string | undefined): string | null {
  return url && /^https?:\/\/\S+$/.test(url.trim()) ? url.trim() : null;
}
