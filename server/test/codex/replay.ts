import { isDeepStrictEqual } from 'node:util';
import type { AppServer, StartAppServer } from '../../src/providers/codex/process.js';
import { modelsByTurn, type UsageSource } from '../../src/providers/codex/usage.js';
import type { IssueToolServer, ToolServerCall } from '../../src/providers/toolServer.js';
import type { ResponseUsage } from '../../src/providers/types.js';
import { OutputLog, isPlaceholderUuid, serialise } from '../recordings/output.js';
import type { Clock } from '../recordings/replay.js';
import { tick, type Wait } from '../recordings/stage.js';
import { REPLAY_CWD, REPLAY_ORIGIN, type Entry, type Message } from './recording.js';
import { play, type CodexSide, type Scenario } from './stage.js';
import { callTool } from './tools.js';

/**
 * Plays a recording back in Codex's place. One cursor goes through the entries
 * of all processes: what Codex wrote it hands over, and at what Orbital wrote
 * it holds until Orbital has. Nothing waits by time: when Orbital, the
 * scenario and the recording have all stopped moving, that is a failure.
 */

/** What tools a replayed session is given: the address the recordings are cleaned to. */
export const TOOLS_TOKEN = 'token';

type Written = { process: number } & ({ message: Message } | { end: true } | { answer: unknown });

type Waiting =
  | { kind: 'ready'; what: string; go: () => void }
  | { kind: 'until'; wait: Wait<unknown>; go: (value: unknown) => void };

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

/** Ticks without a change after which everything has settled: a step of the scenario takes one of its own. */
const QUIET_TICKS = 3;

class Replay implements CodexSide {
  /** The ids Orbital minted this time, and what the recording calls them. */
  readonly recordedIds = new Map<string, string>();
  private readonly entries: { process: number; line: number; entry: Entry }[];
  private readonly took: { thread: string; responses: ResponseUsage[] | null }[];
  private cursor = 0;
  private readonly processes: { onLine: (line: string) => void; exit: (how: { why: string }) => void }[] = [];
  private readonly written: Written[] = [];
  private waiting: Waiting | null = null;
  private doing = 'has not begun';
  /** Grows with everything that happens; standing still over a tick is what "settled" means. */
  private activity = 0;
  finished = false;
  /** Runs a tool of the last session that was given any. */
  private call: (call: ToolServerCall) => Promise<object> = () => Promise.reject(new Error('no tools were given'));

  constructor(files: Entry[][], private readonly clock: Clock, private readonly log: OutputLog) {
    const all = files.flatMap((entries, process) => entries.map((entry, i) => ({ process, line: i + 1, entry })));
    this.took = all.flatMap(({ entry }) => ('took' in entry ? [entry.took] : []));
    this.allTook = [...this.took];
    this.entries = all.filter(({ entry }) => !('took' in entry))
      .sort((a, b) => a.entry.n - b.entry.n);
    log.onChange(() => { this.activity += 1; });
  }

  /** Whole, for what is asked again and again and so not written down. */
  private readonly allTook: { thread: string; responses: ResponseUsage[] | null }[];

  /** Each look finds what the recorded one did, by the thread and in their order. */
  usage: UsageSource = {
    of: (_home, thread) => {
      const at = this.took.findIndex((it) => it.thread === this.asRecorded(thread));
      return Promise.resolve(at < 0 ? [] : JSON.parse(this.asMinted(JSON.stringify(this.took.splice(at, 1)[0].responses))));
    },
    modelsOf: (_home, thread) => {
      const responses = this.allTook.flatMap((it) => (it.thread === this.asRecorded(thread) ? it.responses ?? [] : []));
      return Promise.resolve(modelsByTurn(JSON.parse(this.asMinted(JSON.stringify(responses)))));
    },
  };

  issueToolServer: IssueToolServer = (_sessionId, { tools }, opts) => {
    this.call = (call) => callTool(tools, opts, call);
    return { url: `${REPLAY_ORIGIN}/mcp`, token: TOOLS_TOKEN, revoke: () => {} };
  };

  startAppServer(): StartAppServer {
    return (onLine): AppServer => {
      const process = this.processes.length;
      const wrote = (what: { message: Message } | { end: true }) => {
        this.written.push({ process, ...what });
        this.activity += 1;
      };
      const exited = new Promise<{ why: string }>((resolve) => { this.processes.push({ onLine, exit: resolve }); });
      return { exited, write: (line) => wrote({ message: JSON.parse(line) }), end: () => wrote({ end: true }), kill: () => {} };
    };
  }

  /** The recording has the end already. */
  crash(): void {}

  /** And what came of the browser, and of the account. */
  browse(): Promise<void> {
    return Promise.resolve();
  }

  accountIs(): void {}

  ready(what: string): Promise<void> {
    this.doing = `wants to ${what}`;
    return new Promise((go) => { this.wait({ kind: 'ready', what, go }); });
  }

  until<T>(wait: Wait<T>): Promise<T> {
    this.doing = `waits for ${wait.what}`;
    return new Promise((resolve) => { this.wait({ kind: 'until', wait, go: (value) => resolve(value as T) }); });
  }

  async run(): Promise<void> {
    await this.settle();
    for (; this.cursor < this.entries.length; this.cursor += 1) {
      const { process, entry } = this.entries[this.cursor];
      await this.clock.advanceTo(entry.t);
      await this.settle();
      if (entry.from === 'scenario') {
        if (this.waiting?.kind !== 'ready' || this.waiting.what !== entry.does) throw this.failure(`The recording has the scenario ${entry.does}`);
        await this.act();
      } else if (entry.from === 'orbital') {
        this.accept(process, entry, await this.hold(entry));
      } else {
        // The scenario's own act that has nothing to write, such as a crash.
        while (!this.processes[process] && this.waiting?.kind === 'ready') await this.act();
        if ('exit' in entry) {
          if (this.waiting?.kind === 'ready') await this.act();
          this.processes[process].exit({ why: entry.exit });
        } else if ('call' in entry) {
          void this.call(JSON.parse(this.asMinted(JSON.stringify(entry.call)))).then((answer) => {
            this.written.push({ process, answer });
            this.activity += 1;
          });
        } else if ('message' in entry) {
          this.processes[process].onLine(this.asMinted(JSON.stringify(entry.message)));
        }
      }
      await this.settle();
    }
    while (this.waiting?.kind === 'ready') await this.act();
    if (this.written.length > 0) throw this.failure(`The recording is over, and Orbital wrote more: ${JSON.stringify(this.written[0])}`);
    if (!this.finished) throw this.failure('The recording is over, and the scenario is not');
  }

  private wait(waiting: Waiting): void {
    this.waiting = waiting;
    this.activity += 1;
  }

  private async act(): Promise<void> {
    const { waiting } = this;
    if (waiting?.kind !== 'ready') return;
    this.waiting = null;
    this.doing = `is in the middle of: ${waiting.what}`;
    waiting.go();
    await this.settle();
  }

  private async settle(): Promise<void> {
    let quiet = 0;
    while (quiet < QUIET_TICKS) {
      const before = this.activity;
      await tick();
      const { waiting } = this;
      const found = waiting?.kind === 'until' ? waiting.wait.find() : undefined;
      if (waiting?.kind === 'until' && found) {
        this.waiting = null;
        this.activity += 1;
        found.take();
        waiting.go(found.value);
      }
      quiet = this.activity === before ? quiet + 1 : 0;
    }
  }

  private async hold(entry: Entry): Promise<Written> {
    for (;;) {
      const next = this.written.shift();
      if (next) return next;
      if (this.waiting?.kind !== 'ready') throw this.failure(`Orbital never wrote what the recording has next: ${JSON.stringify(entry)}`);
      await this.act();
    }
  }

  private accept(process: number, entry: Entry, written: Written): void {
    const what = (it: object): object => ('message' in it ? it.message as object : 'answer' in it ? { answer: it.answer } : { end: true });
    const [recorded, now] = [what(entry), what(written)];
    this.learnIds(JSON.stringify(recorded), JSON.stringify(now));
    if (written.process !== process || !isDeepStrictEqual(recorded, JSON.parse(this.asRecorded(JSON.stringify(now))))) {
      throw this.failure(`Orbital wrote something else than the recording has.\n  recorded: ${JSON.stringify(recorded)}\n  now: ${JSON.stringify(now)}`);
    }
  }

  /** Pairs the ids of two messages by their order: the ones that differ are the ones Orbital made up. */
  private learnIds(recorded: string, now: string): void {
    const then = recorded.match(UUID) ?? [];
    (now.match(UUID) ?? []).forEach((id, i) => {
      if (!isPlaceholderUuid(id) && then[i] !== undefined) this.recordedIds.set(id, then[i]);
    });
  }

  private asMinted(text: string): string {
    for (const [minted, recorded] of this.recordedIds) text = text.replaceAll(recorded, minted);
    return text;
  }

  private asRecorded(text: string): string {
    for (const [minted, recorded] of this.recordedIds) text = text.replaceAll(minted, recorded);
    return text;
  }

  private failure(what: string): Error {
    const at = this.entries[this.cursor];
    return new Error([
      what, at ? `At ${at.process + 1}.jsonl:${at.line}.` : 'At the end of the recording.',
      `The scenario ${this.doing}.`, this.log.tail(),
    ].join('\n'));
  }
}

/** Plays `scenario` against its recording, and answers with everything Orbital put out. */
export async function replay(scenario: Scenario, files: Entry[][], clock: Clock): Promise<{ log: OutputLog; text: string }> {
  const log = new OutputLog();
  const codex = new Replay(files, clock, log);
  const played = play(scenario, codex, log, REPLAY_CWD).then(() => { codex.finished = true; });
  let failed: { error: unknown } | null = null;
  played.catch((error: unknown) => { failed = { error }; });
  try {
    await codex.run();
  } catch (error) {
    // What went wrong in the scenario says more than the recording that stopped for it.
    throw (failed as { error: unknown } | null)?.error ?? error;
  }
  await played;
  return { log, text: serialise(log, codex.recordedIds) };
}
