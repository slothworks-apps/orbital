import { randomUUID } from 'node:crypto';
import { Hub } from '../../src/api/hub.js';
import { claudeDirEnv } from '../../src/claudeDirs/paths.js';
import {
  Runner, type DecisionAnswer, type DecisionKind, type PendingDecision, type QueryFn,
} from '../../src/runner/runner.js';
import { SHELL_INTENT_INSTRUCTION } from '../../src/runner/shellIntentHook.js';
import { BackgroundTaskStore } from '../../src/transcript/backgroundTasks.js';
import { SubagentStore, SubagentTranscripts } from '../../src/transcript/subagents.js';
import type { PermissionMode, SessionStatus } from '../../src/types.js';
import { shownArgs, type OutputLog } from './output.js';

/**
 * The stage a scenario plays on: a Runner wired to the real task trackers as
 * `index.ts` wires it, with everything it puts out logged. The recorder and
 * the replay build the same one and differ only in the `Sdk` behind it.
 */

/** Something a scenario waits for. `take` marks it as seen, so the next wait looks past it. */
export interface Wait<T> {
  what: string;
  find(): { value: T; take(): void } | undefined;
}

/** The side of the stage where the Claude Agent SDK is, real or replayed. */
export interface Sdk {
  queryFn: QueryFn;
  newSessionId(): string;
  /** Resolves when the scenario may do `what`: at once while recording, where the recording has it in a replay. */
  ready(what: string): Promise<void>;
  /** Resolves when `wait` finds its thing, and rejects when it never will. */
  until<T>(wait: Wait<T>): Promise<T>;
  /** How many queries were started, and whether the `index`th has ended. */
  started(): number;
  ended(index: number): boolean;
}

export interface Place {
  cwd: string;
  /** The Claude directory; a replay gives an empty one, so that no real settings are read. */
  configDir: string;
  /** What `env` is built from. */
  env: NodeJS.ProcessEnv;
}

export interface Scenario {
  name: string;
  /** Files the project folder holds when the recording begins, by name. */
  files?: Record<string, string>;
  run(stage: Stage): Promise<void>;
}

type RunnerDeps = ConstructorParameters<typeof Runner>[0];
/** Every callback the Runner has. Required, so that a new one cannot be left out of the log unnoticed. */
type Callbacks = Required<Pick<RunnerDeps, Extract<keyof RunnerDeps, `on${string}`>>>;

const CLAUDE_DIR_ID = 1;

interface StartOptions {
  permissionMode?: PermissionMode;
  model?: string;
}

/** The small model: the recordings are about the stream, not about what is said in it. */
const MODEL = 'haiku';

/** One tick of the real event loop: every promise already on its way has settled after it. */
export const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export class Stage {
  readonly runner: Runner;
  readonly sessions: PlayedSession[] = [];

  constructor(readonly sdk: Sdk, readonly log: OutputLog, readonly place: Place) {
    const hub = new Hub();
    hub.onPublish((topic, payload) => log.push({ hub: topic, payload }));

    const subagents = new SubagentStore();
    const subagentTranscripts = new SubagentTranscripts();
    // The exit code is read from a file the recording does not hold.
    const backgroundTasks = new BackgroundTaskStore({ readExitCode: () => undefined });
    const contextUsed = new Map<string, number | null>();

    const logged = <A extends unknown[]>(name: string, then?: (...args: A) => void) => (...args: A): void => {
      log.push({ callback: name, args: shownArgs(args) });
      then?.(...args);
    };
    const callbacks: Callbacks = {
      onStatus: logged('onStatus'),
      onOwnership: logged('onOwnership', (sessionId, status) => {
        if (status !== null) return;
        subagents.drop(sessionId);
        subagentTranscripts.drop(sessionId);
        backgroundTasks.endAll(sessionId);
      }),
      onTurnUsage: logged('onTurnUsage'),
      onUsage: logged('onUsage'),
      onCompactWindow: logged('onCompactWindow'),
      onContextUsed: logged('onContextUsed', (sessionId, used) => void contextUsed.set(sessionId, used)),
      onInit: logged('onInit'),
      onEntries: logged('onEntries'),
      onTaskEvent: logged('onTaskEvent', (sessionId, msg) => {
        subagents.feedTask(sessionId, msg);
        backgroundTasks.feedTask(sessionId, msg, (toolUseId) => this.runner.launchingCall(sessionId, toolUseId));
      }),
      onToolUse: logged('onToolUse'),
      onTaskOutputPath: logged('onTaskOutputPath', (sessionId, toolUseId, path) => {
        backgroundTasks.setOutputPath(sessionId, toolUseId, path);
      }),
      onTurnBoundary: logged('onTurnBoundary'),
      onDecision: logged('onDecision'),
      onRateLimit: logged('onRateLimit'),
      onLimitHit: logged('onLimitHit'),
      onTurnEnd: logged('onTurnEnd'),
      onProviderSession: logged('onProviderSession'),
      onPermissionMode: logged('onPermissionMode'),
      onPermissionWait: logged('onPermissionWait'),
      onError: logged('onError'),
      onCompaction: logged('onCompaction'),
    };
    this.runner = new Runner({
      ...callbacks,
      hub,
      queryFn: sdk.queryFn,
      newSessionId: () => sdk.newSessionId(),
      subagentTranscripts,
      hasLiveBackgroundWork: (sessionId) =>
        subagents.running(sessionId).length > 0 || backgroundTasks.awaited(sessionId).length > 0,
      keepsAwake: (sessionId) => backgroundTasks.kept(sessionId).length > 0,
      readContextUsed: (sessionId) => contextUsed.get(sessionId) ?? null,
      cwdOf: () => place.cwd,
      envFor: () => claudeDirEnv(place.env, place.configDir),
      claudeDirPath: () => place.configDir,
      appendix: () => SHELL_INTENT_INSTRUCTION,
      // Off the web, so that a recording depends on nothing outside its folder.
      sessionTools: () => ({ tools: [], disallowedTools: ['WebFetch', 'WebSearch'] }),
    });
    // Enough for the `orbital` MCP server to be there, as in every session.
    this.runner.sessionKeeper = { list: () => [], archive: () => Promise.resolve([]) };
  }

  /** Starts a session with its first message. */
  start(prompt: string, options: StartOptions = {}): Promise<PlayedSession> {
    return this.launch(`start a session with "${prompt}"`, { prompt }, options);
  }

  /** One thing the scenario does, once the SDK's side is ready for it. */
  async act<T>(what: string, action: () => T | Promise<T>): Promise<T> {
    await this.sdk.ready(what);
    const result = await action();
    // What it set off reaches the SDK before the scenario goes on, so that two
    // actions in a row are recorded in the order they were made.
    await tick();
    return result;
  }

  async launch(
    what: string,
    start: Omit<Parameters<Runner['start']>[0], 'cwd' | 'permissionMode'>,
    options: StartOptions,
  ): Promise<PlayedSession> {
    const id = await this.act(what, () =>
      this.runner.start({
        cwd: this.place.cwd, permissionMode: options.permissionMode ?? 'acceptEdits', model: options.model ?? MODEL,
        claudeDirId: CLAUDE_DIR_ID, ...start,
      }));
    const session = this.sessions.find((s) => s.id === id) ?? new PlayedSession(this, id, options);
    session.query = this.sdk.started() - 1;
    if (!this.sessions.includes(session)) this.sessions.push(session);
    return session;
  }
}

/** What a scenario does with one session, and what it can wait for. */
export class PlayedSession {
  /** The query the session runs in now, by the order the queries were started. */
  query = 0;
  /** How far each kind of wait has looked into the log. */
  private seen = { turnEnd: 0, decision: 0, taskEnd: 0, text: 0, says: 0 };
  /** What a rewind of the newest turn needs: the turn's own uuid, and the entry before it. */
  private newestTurn: { uuid: string; after: string } | null = null;

  constructor(private stage: Stage, readonly id: string, private options: StartOptions) {}

  async send(text: string): Promise<void> {
    await this.stage.act(`send "${text}"`, () => {
      const after = this.lastAnswer();
      const uuid = this.stage.runner.send(this.id, text);
      this.newestTurn = uuid && after ? { uuid, after } : null;
    });
  }

  /** Answers the decision the session is waiting on. */
  async answer(answer: DecisionAnswer): Promise<void> {
    await this.stage.act(`answer ${JSON.stringify(answer)}`, () => {
      const pending = this.stage.runner.pendingDecision(this.id);
      if (!pending) throw new Error('the scenario answers a decision, and none is pending');
      if (!this.stage.runner.answerDecision(this.id, pending.id, answer)) {
        throw new Error(`the Runner did not take ${JSON.stringify(answer)} for a ${pending.kind}`);
      }
    });
  }

  allow(): Promise<void> {
    return this.answer({ approved: true });
  }

  deny(message?: string): Promise<void> {
    return this.answer({ approved: false, message });
  }

  interrupt(): Promise<void> {
    return this.stage.act('interrupt', () => this.stage.runner.interrupt(this.id));
  }

  setPermissionMode(mode: PermissionMode): Promise<void> {
    return this.stage.act(`switch to ${mode}`, () => this.stage.runner.setPermissionMode(this.id, mode));
  }

  /** Stops the session and waits for its query to end. */
  async stop(): Promise<void> {
    const query = this.query;
    await this.stage.act('stop the session', () => this.stage.runner.stop(this.id));
    await this.until({
      what: 'the stopped query to end',
      find: () => (this.stage.sdk.ended(query) ? { value: undefined, take: () => {} } : undefined),
    });
  }

  /** Continues a stopped session with its next message. */
  async resume(prompt: string): Promise<void> {
    await this.stage.launch(`resume with "${prompt}"`, { prompt, resume: this.id }, this.options);
  }

  /** Starts a new session from a copy of this one, which goes on beside it. */
  fork(prompt: string): Promise<PlayedSession> {
    return this.stage.launch(`fork with "${prompt}"`, { prompt, resume: this.id, forkSession: true }, this.options);
  }

  /** Drops the newest turn, which `send` made, and goes on with `prompt` in its place. */
  async rewind(prompt: string): Promise<void> {
    const turn = this.newestTurn;
    if (!turn) throw new Error('a rewind needs a turn sent after an answer');
    await this.stage.act('stop the session for a rewind', () => this.stage.runner.stopAndWait(this.id));
    const told = (name: string) => (...args: unknown[]) => this.stage.log.push({ callback: `rewind.${name}`, args });
    await this.stage.launch(`rewind to "${prompt}"`, {
      prompt, resume: this.id, resumeSessionAt: turn.after, resumeDropsTurn: turn.uuid, promptUuid: randomUUID(),
      rewind: { started: told('started'), refused: told('refused') },
    }, this.options);
    this.newestTurn = null;
  }

  until<T>(wait: Wait<T>): Promise<T> {
    return this.stage.sdk.until(wait);
  }

  /** Waits, and says yes to whatever the session asks meanwhile. */
  async allowUntil<T>(wait: Wait<T>): Promise<T> {
    for (;;) {
      const ask = this.decision();
      const found = await this.until<{ done: T } | { asked: PendingDecision }>({
        what: `${wait.what}, allowing what is asked meanwhile`,
        find: () => {
          const done = wait.find();
          if (done) return { value: { done: done.value }, take: done.take };
          const asked = ask.find();
          return asked && { value: { asked: asked.value }, take: asked.take };
        },
      });
      if ('done' in found) return found.done;
      if (found.asked.kind === 'question') throw new Error('the session asked a question the scenario does not answer');
      await this.allow();
    }
  }

  /** The session to be in this status now. */
  status(status: SessionStatus): Wait<void> {
    return {
      what: `the session to be ${status}`,
      find: () => (this.stage.runner.status(this.id) === status ? { value: undefined, take: () => {} } : undefined),
    };
  }

  /**
   * The next turn the CLI ended with a `result`. Not the end an interrupt
   * announces ahead of it: a message sent between the two would land in a
   * turn that is still ending.
   */
  turnEnd(): Wait<void> {
    return {
      what: 'the turn to end',
      find: () => {
        const result = this.next('turnEnd', (e) => 'hub' in e && e.payload.event === 'turn_result');
        const end = result && this.next('turnEnd', (e) => 'callback' in e && e.callback === 'onTurnEnd', result.at);
        return end && { value: undefined, take: end.take };
      },
    };
  }

  /** The next decision put in front of the user, of one kind or of any. */
  decision(kind?: DecisionKind): Wait<PendingDecision> {
    return {
      what: `a ${kind ?? 'decision'} to be shown to the user`,
      find: () => {
        const found = this.next('decision', (e) =>
          'hub' in e && e.payload.event === 'decision_pending' && (!kind || e.payload.decision.kind === kind));
        return found && { value: (found.entry as { payload: any }).payload.decision as PendingDecision, take: found.take };
      },
    };
  }

  /** The next background task or subagent to end. */
  taskEnd(): Wait<void> {
    return {
      what: 'a task to end',
      find: () => {
        const found = this.next('taskEnd', (e) =>
          'callback' in e && e.callback === 'onTaskEvent' && e.args[1].subtype === 'task_notification');
        return found && { value: undefined, take: found.take };
      },
    };
  }

  /** The first text of an answer still being written. */
  streaming(): Wait<void> {
    return {
      what: 'an answer to be streaming',
      find: () => {
        const found = this.next('text', (e) => 'hub' in e && e.payload.event === 'delta' && e.payload.role === 'assistant');
        return found && { value: undefined, take: found.take };
      },
    };
  }

  /**
   * An answer with this text in it. A `turnEnd` waited for next is the end of
   * the turn it was said in, however many turns came before: whether the CLI
   * takes a message into the running turn or gives it one of its own is not
   * the scenario's to know.
   */
  says(text: string): Wait<void> {
    return {
      what: `the answer "${text}"`,
      find: () => {
        const found = this.next('says', (e) =>
          'hub' in e && e.payload.event === 'message' && e.payload.message.role === 'assistant' &&
          String(e.payload.message.text).includes(text));
        return found && {
          value: undefined,
          take: () => {
            found.take();
            this.seen.turnEnd = Math.max(this.seen.turnEnd, found.at);
          },
        };
      },
    };
  }

  private next(kind: keyof PlayedSession['seen'], matches: (e: OutputLog['entries'][number]) => boolean, from = this.seen[kind]) {
    const { entries } = this.stage.log;
    for (let i = from; i < entries.length; i++) {
      const entry = entries[i];
      const ours = 'hub' in entry ? entry.hub === `session:${this.id}` : 'callback' in entry && entry.args[0] === this.id;
      if (ours && matches(entry)) return { entry, at: i + 1, take: () => { this.seen[kind] = i + 1; } };
    }
    return undefined;
  }

  /** The uuid of the last entry the main loop's assistant wrote. */
  private lastAnswer(): string | null {
    for (const e of [...this.stage.log.entries].reverse()) {
      if (!('callback' in e) || e.callback !== 'onEntries' || e.args[0] !== this.id) continue;
      if (e.args[1][0].type === 'assistant') return e.args[1][0].uuid as string;
    }
    return null;
  }
}

/** Plays a scenario and stops what it left running, so that every recording has each query's end. */
export async function play(scenario: Scenario, sdk: Sdk, log: OutputLog, place: Place): Promise<void> {
  const stage = new Stage(sdk, log, place);
  try {
    await scenario.run(stage);
    for (const session of stage.sessions) {
      if (stage.runner.active().includes(session.id)) await session.stop();
    }
  } finally {
    stage.runner.dispose();
  }
}
