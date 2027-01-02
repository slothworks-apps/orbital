import { NO_CAPABILITIES, type Capabilities, type ProviderId } from '@orbital/shared/providers';
import type { ImageWriter } from '../../images/store.js';
import type { DriverModes } from '../modes.js';
import type {
  ConversationRef, DriverHistory, DriverHost, DriverSession, DriverStart, HelperAnswer, HelperQuery, ProviderCheck,
  ProviderDriver, ResponseUsage,
} from '../types.js';
import { Accounts, readAccount } from './account.js';
import { askCodex } from './helper.js';
import { CodexReader, historyPage, rewindPlace } from './history.js';
import { readModels } from './models.js';
import { CODEX_MODES, hasMethod, readModes } from './modes.js';
import { OutputFiles } from './outputs.js';
import { ASK_USER_TOOL } from './questions.js';
import { CodexUnavailableError, codexEnv, codexHomeOf, findCodex, LOWEST_CODEX_VERSION, startAppServer, type StartAppServer } from './process.js';
import { DisconnectedError, type RpcClient } from './rpc.js';
import { CodexSession } from './session.js';
import { TerminalThreads } from './terminalThreads.js';
import { UsageFiles, type UsageSource } from './usage.js';

/** What `sessions.provider` says of a session on Codex. */
export const CODEX_PROVIDER: ProviderId = 'codex';

const SWITCHED_OFF = 'Codex is switched off in Settings › Experimental.';
const NOT_LOGGED_IN = 'Codex is not logged in.';

export interface CodexDriverDeps {
  /** The switch in Settings; absent, on. */
  isOn?: () => boolean;
  /** The path to `codex` from the settings; empty or absent, the one on the PATH. */
  codexPath?: () => string;
  /** The Codex directory (`CODEX_HOME`) of a profile, or of the default one; undefined, Codex's own. */
  codexHome?: (claudeDirId?: number) => string | undefined;
  /** Where the images in a conversation read from Codex are kept. */
  images?: ImageWriter;
  /**
   * A directory of the driver's own for the output of background commands,
   * where no sandbox of theirs lets them write (`OutputFiles`); absent, no
   * output is kept.
   */
  outputDir?: string;
  /** Reads what answers took: a recording in tests. */
  usage?: UsageSource;
  /** Starts the process: a recording in tests. */
  startAppServer?: () => StartAppServer;
}

/** Runs sessions on `codex app-server`, one process each. */
export class CodexDriver implements ProviderDriver {
  readonly id = CODEX_PROVIDER;
  readonly name = 'Codex';
  readonly questionTool = ASK_USER_TOOL;
  readonly lowestVersion = LOWEST_CODEX_VERSION;
  readonly fencesAtStart = true;
  readonly history: DriverHistory;
  readonly terminalSessions: TerminalThreads;
  readonly account: Accounts;
  private known: DriverModes = CODEX_MODES;
  private compacts = true;
  private readonly sessions = new Set<CodexSession>();
  /** One reader per Codex directory. */
  private readonly readers = new Map<string, CodexReader>();

  private readonly outputs: OutputFiles | null;
  private readonly usage: UsageSource;

  constructor(private readonly deps: CodexDriverDeps = {}) {
    this.outputs = deps.outputDir !== undefined ? new OutputFiles(deps.outputDir) : null;
    this.usage = deps.usage ?? new UsageFiles();
    this.terminalSessions = new TerminalThreads({
      ask: (claudeDirId, question) => this.reader(claudeDirId).ask(question),
      homeOf: (claudeDirId) => codexHomeOf(process.env, this.homeOf(claudeDirId)),
      runs: (threadId) => this.occupies(threadId) !== undefined,
    });
    this.account = new Accounts({
      ask: (claudeDirId, question) => this.reader(claudeDirId).ask(question),
      appServer: (claudeDirId) => this.appServer(this.homeOf(claudeDirId)), homeOf: (claudeDirId) => this.homeOf(claudeDirId),
      changed: (claudeDirId) => this.reader(claudeDirId).renew(),
    });
    this.history = {
      page: async (of, request) => {
        const running = this.runs(of.providerSessionId);
        const models = await this.usage.modelsOf(this.usageHome(of.claudeDirId), of.providerSessionId);
        if (running) {
          try {
            return await running.history(request, models);
          } catch (error) {
            // It ended with the question on its way; the reader has what it wrote.
            if (!(error instanceof DisconnectedError)) throw error;
          }
        }
        return this.about(of, (rpc) => historyPage(rpc, of.providerSessionId, request, models, deps.images));
      },
      usage: ({ providerSessionId, claudeDirId }) => this.taken(providerSessionId, claudeDirId),
      rewindPlace: (of, uuid) => this.about(of, (rpc) => rewindPlace(rpc, of.providerSessionId, uuid)),
    };
  }

  /**
   * What the driver has, as far as the installed Codex does (`check`).
   */
  get capabilities(): Capabilities {
    return { ...NO_CAPABILITIES, setModel: true, setMode: true, stopTask: true, commands: true, contextReport: true, mcp: true, compact: this.compacts, crewMember: true, fork: true, rewind: true, helperQueries: true };
  }

  /** The last modes Codex told of (`check`), or the ones every Codex has. */
  get modes(): DriverModes {
    return this.known;
  }

  start(start: DriverStart, host: DriverHost): DriverSession {
    const { claudeDirId, fork, providerSessionId } = start;
    // Codex refuses a conversation that a process has which is only ending.
    const before = fork || providerSessionId === undefined ? undefined : this.occupies(providerSessionId);
    const session = new CodexSession(start, host, {
      appServer: () => this.appServer(this.homeOf(claudeDirId)), modes: () => this.modes, outputs: this.outputs,
      taken: (threadId) => this.taken(threadId, claudeDirId), ...(before?.ending ? { free: before.exited } : {}),
    });
    this.sessions.add(session);
    void session.exited.then(() => this.sessions.delete(session));
    return session;
  }

  defaultProfilePath(): string {
    return codexHomeOf(process.env);
  }

  async helperQuery(query: HelperQuery): Promise<HelperAnswer> {
    try {
      return await askCodex(this.appServer(this.homeOf(query.claudeDirId)), query);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  off(): string | null {
    return this.deps.isOn?.() === false ? SWITCHED_OFF : null;
  }

  /** Asks the installed Codex what it has, and offers the modes its settings allow from here on. */
  async check(): Promise<ProviderCheck> {
    const path = this.deps.startAppServer ? null : this.programPath();
    const program = (version: string | null) => (path === null ? null : { path, version });
    try {
      return await this.reader().ask(async (rpc, version) => {
        const [models, modes, { needed, loggedIn }, compacts] = await Promise.all([
          readModels(rpc), readModes(rpc), readAccount(rpc), hasMethod(rpc, 'thread/compact/start'),
        ]);
        // What a session may start in is one list for all profiles: the default one's.
        this.known = modes;
        this.compacts = compacts;
        return needed && !loggedIn
          ? { status: 'not_logged_in', message: NOT_LOGGED_IN, program: program(version) }
          : { status: 'ready', models, program: program(version) };
      });
    } catch (error) {
      const [status, version] = error instanceof CodexUnavailableError ? [error.status, error.version] as const : ['failed', null] as const;
      return { status, message: error instanceof Error ? error.message : String(error), program: program(version) };
    }
  }

  forget(sessionIds: readonly string[]): void {
    this.outputs?.forget(sessionIds);
  }

  /** Ends what the driver keeps running for itself. The sessions are the Runner's to end. */
  dispose(): void {
    this.account.dispose();
    for (const reader of this.readers.values()) reader.end();
    this.readers.clear();
  }

  private runs(threadId: string): CodexSession | undefined {
    return [...this.sessions].find((session) => session.holds(threadId));
  }

  private occupies(threadId: string): CodexSession | undefined {
    return [...this.sessions].find((session) => session.occupies(threadId));
  }

  /** Asks about a conversation, in the profile it is in. */
  private about<T>({ claudeDirId }: ConversationRef, question: (rpc: RpcClient) => Promise<T>): Promise<T> {
    return this.reader(claudeDirId).ask(question);
  }

  private taken(threadId: string, claudeDirId?: number): Promise<ResponseUsage[] | null> {
    return this.usage.of(this.usageHome(claudeDirId), threadId);
  }

  private usageHome(claudeDirId?: number): string {
    return codexHomeOf(process.env, this.homeOf(claudeDirId));
  }

  private homeOf(claudeDirId?: number): string {
    return this.deps.codexHome?.(claudeDirId) ?? '';
  }

  private reader(claudeDirId?: number): CodexReader {
    const home = this.homeOf(claudeDirId);
    let reader = this.readers.get(home);
    if (!reader) {
      reader = new CodexReader(() => this.appServer(home));
      this.readers.set(home, reader);
    }
    return reader;
  }

  private programPath(): string | null {
    return findCodex({ override: this.deps.codexPath?.() ?? '' });
  }

  private appServer(home: string): StartAppServer {
    if (this.deps.startAppServer) return this.deps.startAppServer();
    const path = this.programPath();
    if (path === null) {
      const override = this.deps.codexPath?.() ?? '';
      throw new CodexUnavailableError(override.trim()
        ? `There is no Codex to run at ${override.trim()}.`
        : 'Codex was not found on this computer. Install it, or set the path to it in Settings › Experimental.', 'not_found');
    }
    return startAppServer({ path, env: codexEnv(process.env, home, path) });
  }
}
