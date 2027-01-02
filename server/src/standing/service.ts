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
import { nextDue } from './schedule.js';
import type { StandingStore, StoredAgent, StoredProposal, StoredRound } from './store.js';

/** At most so many rounds at once on a device, of different agents. */
export const ROUNDS_AT_ONCE = 2;
const TICK_MS = 60_000;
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
  addTree(cwd: string, branch: string): Promise<{ tree: string; branch: string; cwd: string } | null>;
  /** Takes the worktree away; the branch stays when something was done on it. */
  dropTree(tree: string, branch: string): Promise<void>;
  launch(o: { sessionId: string; cwd: string; prompt: string; claudeDirId: number; model: string | null }): Promise<unknown>;
  say(sessionId: string, text: string): void;
  /** Ends the round's session for good. */
  end(sessionId: string): Promise<void>;
  /** Whether something the session started still works. */
  busy(sessionId: string): boolean;
  /** The least that is left in any window of the account, in per cent, and when it comes back; null when not known. */
  left(claudeDirId: number): { percent: number; resetsAt: number | null } | null;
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
}

const branchSlug = (name: string): string =>
  name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'work';

function stamp(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
}

const asDraft = ({ id: _i, createdAt: _c, updatedAt: _u, openedAt: _o, notes: _n, pausedAt: _p, ...draft }: StoredAgent): StandingDraft => draft;

export class StandingService {
  private readonly running = new Map<string, Running>();
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private again = false;

  /** Every round's session this process knew of: frames about one are asked for all the time. */
  private sessionIds: Set<string> | null = null;

  constructor(private readonly deps: StandingDeps) {}

  useHost(host: StandingHost): void {
    Object.assign(this.deps, host);
  }

  /** Closes what the last run of the server left open, and starts the clock. */
  start(): void {
    for (const round of this.deps.store.openRounds()) {
      this.deps.store.endRound(round.id, 'cut_off', 'Orbital stopped while it worked', this.deps.now());
      void this.clear(round);
    }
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
    this.deps.store.update(id, this.checked(withDefaults({ ...asDraft(was), ...draft })), this.deps.now());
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
    this.changed(id);
  }

  async delete(id: string): Promise<void> {
    this.found(id);
    // Paused first: nothing may start one while the round is being ended.
    this.deps.store.setPaused(id, true, this.deps.now());
    await this.cut(id, 'Deleted');
    this.deps.store.delete(id);
    this.deps.publish({ event: 'remove', id });
  }

  /** A round by hand: whatever its hours and its schedule say, and however much waits. */
  async runNow(id: string): Promise<void> {
    this.on();
    const agent = this.found(id);
    const state = this.stateOf(agent);
    if (state.kind === 'paused') throw new StandingRefusal('It is paused. Resume it first.', 'paused');
    if (state.kind === 'working') throw new StandingRefusal('It is at work already.', 'working');
    if (state.kind === 'held' && state.why === 'folder') throw new StandingRefusal('Its folder is not there.', 'folder');
    if (this.limitOf(agent)) throw new StandingRefusal('The limit is at the share it leaves you.', 'limit');
    if (this.running.size >= ROUNDS_AT_ONCE) throw new StandingRefusal(`${ROUNDS_AT_ONCE} agents work already. Try it when one is done.`, 'busy');
    await this.begin(agent);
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

  /** The user's answer; `draft` is the proposal as they edited it. */
  answer(id: string, { approved, draft }: { approved: boolean; draft?: Partial<StandingDraft> }): StandingAgent | null {
    this.on();
    const proposal = this.deps.store.proposal(id);
    if (!proposal) throw new StandingRefusal('There is no such proposal.', 'not_found');
    if (proposal.state !== 'pending') throw new StandingRefusal('This proposal was answered already.', 'answered');
    const final = approved ? this.checked(withDefaults({ ...proposal.draft, ...draft })) : proposal.draft;
    const agent = !approved ? null : proposal.agentId === null ? this.create(final) : this.change(proposal.agentId, final);
    this.deps.store.answerProposal(id, approved ? 'approved' : 'declined', final, this.deps.now());
    this.deps.publish({ event: 'proposal', proposal: this.deps.store.proposal(id)! });
    const edited = approved && JSON.stringify(final) !== JSON.stringify(proposal.draft);
    this.deps.tell(proposal.sessionId, !agent ? 'Not wanted' : proposal.agentId === null ? `${agent.name} is set up` : `${agent.name} is changed`, !agent
      ? 'The user does not want this standing agent. Do not propose it again unless they ask.' : `The user ${edited ? 'changed the proposal and approved it' : 'approved it'}. The standing agent "${agent.name}" ${proposal.agentId === null ? 'is set up' : 'is changed'}. Tell them in one sentence when it works next.`);
    return agent;
  }

  // ── What a round says ─────────────────────────────────────────────────

  isRound(sessionId: string): boolean {
    this.sessionIds ??= new Set(this.deps.store.roundSessions());
    return this.sessionIds.has(sessionId);
  }

  /** The branch of a round and the tools its agent may use: what its calls are checked against. */
  boundsOf(sessionId: string): { branch: string | null; may: readonly string[] } | null {
    const round = this.deps.store.roundOf(sessionId);
    const agent = round && this.deps.store.agent(round.agentId);
    return agent ? { branch: round.branch, may: agent.may } : null;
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
    for (const [agentId, run] of this.running) {
      const agent = this.deps.store.agent(agentId);
      if (!on) await this.finish(run, 'cut_off', 'Standing agents were switched off');
      else if (agent && this.deps.now() - run.round.startedAt > agent.roundMinutes * MINUTE) {
        await this.finish(run, 'cut_off', `Stopped after ${agent.roundMinutes} minutes`);
      }
    }
    if (!on) return;
    for (const agent of this.deps.store.agents()) {
      if (this.running.size >= ROUNDS_AT_ONCE) return;
      const state = this.stateOf(agent);
      if (state.kind === 'asleep' && state.nextAt !== null && state.nextAt <= this.deps.now()) await this.begin(agent);
    }
  }

  private async begin(agent: StoredAgent): Promise<void> {
    const { store } = this.deps;
    const sessionId = randomUUID();
    const before = store.rounds(agent.id, { limit: ROUNDS_TOLD });
    const run: Running = { round: store.beginRound(agent.id, sessionId, this.deps.deviceId(), this.deps.now()), reminded: false, words: null, left: false, closing: null };
    this.running.set(agent.id, run);
    this.sessionIds?.add(sessionId);
    this.deps.publish({ event: 'upsert', agent: this.get(agent.id)! });
    try {
      const made = await this.deps.addTree(agent.cwd, `agent/${branchSlug(agent.name)}/${stamp(this.deps.now())}`);
      if (made) {
        store.setTree(run.round.id, made.branch, made.tree);
        run.round = { ...run.round, branch: made.branch, tree: made.tree };
      }
      // Paused, deleted or switched off while its worktree was made.
      if (run.closing) return void await this.clear(run.round);
      await this.deps.launch({
        sessionId, cwd: made?.cwd ?? agent.cwd, claudeDirId: agent.claudeDirId, model: agent.model,
        prompt: roundPrompt(agent, { results: store.results(agent.id, { open: true }), rounds: before, branch: made?.branch ?? null }),
      });
      if (run.closing) await this.clear(run.round);
    } catch (err) {
      this.deps.onError(err, 'starting a round of a standing agent', sessionId);
      await this.finish(run, 'cut_off', `It did not start: ${err instanceof Error ? err.message : String(err)}`);
    }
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
      await this.clear(run.round);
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

  /** Ends a round's session and takes its worktree away. Neither may keep the record from being closed. */
  private async clear(round: StoredRound): Promise<void> {
    try {
      await this.deps.end(round.sessionId);
      if (round.tree && round.branch) await this.deps.dropTree(round.tree, round.branch);
    } catch (err) {
      this.deps.onError(err, 'clearing up after a round of a standing agent', round.sessionId);
    }
  }

  // ── What follows from what is stored ──────────────────────────────────

  private stateOf(agent: StoredAgent): StandingState {
    const run = this.running.get(agent.id);
    if (run) return { kind: 'working', roundId: run.round.id, since: run.round.startedAt };
    if (agent.pausedAt !== null) return { kind: 'paused' };
    if (!this.deps.folderExists(agent.cwd)) return { kind: 'held', why: 'folder', until: null };
    const limit = this.limitOf(agent);
    if (limit) return { kind: 'held', why: 'limit', until: limit.resetsAt };
    if (this.deps.store.results(agent.id, { open: true }).length >= agent.mostWaiting) return { kind: 'held', why: 'waiting', until: null };
    const rounds = this.deps.store.rounds(agent.id);
    const idle = rounds.findIndex((round) => round.end === 'left');
    return { kind: 'asleep', nextAt: nextDue(agent, rounds[0] ?? null, idle === -1 ? rounds.length : idle, this.deps.now()) };
  }

  private limitOf(agent: StandingDraft): { resetsAt: number | null } | null {
    const left = this.deps.left(agent.claudeDirId);
    if (!left || left.percent >= agent.reserve) return null;
    // A reading from before the reset says nothing of now.
    return left.resetsAt !== null && left.resetsAt <= this.deps.now() ? null : { resetsAt: left.resetsAt };
  }

  private shape(agent: StoredAgent): StandingAgent {
    const { pausedAt: _paused, ...rest } = agent;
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

/** Only a web address is a link; anything else an agent wrote there is dropped. */
function linkOf(url: string | undefined): string | null {
  return url && /^https?:\/\/\S+$/.test(url.trim()) ? url.trim() : null;
}
