import { NO_CAPABILITIES, type Capabilities, type ProviderId } from '@orbital/shared/providers';
import type { ImageWriter } from '../../images/store.js';
import type { DriverModes } from '../modes.js';
import type {
  ConversationRef, DriverHistory, DriverHost, DriverSession, DriverStart, ProviderCheck, ProviderDriver,
} from '../types.js';
import { CodexReader, historyPage, rewindPlace } from './history.js';
import { lacksLogin, readModels } from './models.js';
import { CODEX_MODES, hasMethod, readModes } from './modes.js';
import { OutputFiles } from './outputs.js';
import { ASK_USER_TOOL } from './questions.js';
import { CodexUnavailableError, codexEnv, findCodex, startAppServer, type StartAppServer } from './process.js';
import { DisconnectedError, type RpcClient } from './rpc.js';
import { CodexSession } from './session.js';

/** What `sessions.provider` says of a session on Codex. */
export const CODEX_PROVIDER: ProviderId = 'codex';

const SWITCHED_OFF = 'Codex is switched off in Settings › Experimental.';
const NOT_LOGGED_IN = 'Codex is not logged in. Run `codex login` in a terminal.';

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
  /** Starts the process: a recording in tests. */
  startAppServer?: () => StartAppServer;
}

/** Runs sessions on `codex app-server`, one process each. */
export class CodexDriver implements ProviderDriver {
  readonly id = CODEX_PROVIDER;
  readonly name = 'Codex';
  readonly questionTool = ASK_USER_TOOL;
  readonly history: DriverHistory;
  private known: DriverModes = CODEX_MODES;
  private compacts = true;
  private readonly sessions = new Set<CodexSession>();
  /** One reader per Codex directory. */
  private readonly readers = new Map<string, CodexReader>();

  private readonly outputs: OutputFiles | null;

  constructor(private readonly deps: CodexDriverDeps = {}) {
    this.outputs = deps.outputDir !== undefined ? new OutputFiles(deps.outputDir) : null;
    this.history = {
      page: async (of, request) => {
        const running = [...this.sessions].find((session) => session.holds(of.providerSessionId));
        if (running) {
          try {
            return await running.history(request);
          } catch (error) {
            // It ended with the question on its way; the reader has what it wrote.
            if (!(error instanceof DisconnectedError)) throw error;
          }
        }
        return this.about(of, (rpc) => historyPage(rpc, of.providerSessionId, request, deps.images));
      },
      rewindPlace: (of, uuid) => this.about(of, (rpc) => rewindPlace(rpc, of.providerSessionId, uuid)),
    };
  }

  /** What the driver has (spec 2026-12-29-codex-control-design § Capabilities), as far as the installed Codex does (`check`). */
  get capabilities(): Capabilities {
    return { ...NO_CAPABILITIES, setModel: true, setMode: true, stopTask: true, compact: this.compacts, rewind: true, fork: true };
  }

  /** The last modes Codex told of (`check`), or the ones every Codex has. */
  get modes(): DriverModes {
    return this.known;
  }

  start(start: DriverStart, host: DriverHost): DriverSession {
    const session = new CodexSession(start, host, () => this.appServer(this.homeOf(start.claudeDirId)), () => this.modes, this.outputs);
    this.sessions.add(session);
    void session.exited.then(() => this.sessions.delete(session));
    return session;
  }

  off(): string | null {
    return this.deps.isOn?.() === false ? SWITCHED_OFF : null;
  }

  /** Asks the installed Codex what it has, and offers the modes its settings allow from here on. */
  async check(): Promise<ProviderCheck> {
    try {
      return await this.reader().ask(async (rpc) => {
        const [models, modes, loggedOut, compacts] = await Promise.all([
          readModels(rpc), readModes(rpc), lacksLogin(rpc), hasMethod(rpc, 'thread/compact/start'),
        ]);
        this.known = modes;
        this.compacts = compacts;
        return loggedOut ? { status: 'not_logged_in', message: NOT_LOGGED_IN } : { status: 'ready', models };
      });
    } catch (error) {
      const status = error instanceof CodexUnavailableError ? error.status : 'failed';
      return { status, message: error instanceof Error ? error.message : String(error) };
    }
  }

  forget(sessionIds: readonly string[]): void {
    this.outputs?.forget(sessionIds);
  }

  /** Ends what the driver keeps running for itself. The sessions are the Runner's to end. */
  dispose(): void {
    for (const reader of this.readers.values()) reader.end();
    this.readers.clear();
  }

  /** Asks about a conversation, in the profile it is in. */
  private about<T>({ claudeDirId }: ConversationRef, question: (rpc: RpcClient) => Promise<T>): Promise<T> {
    return this.reader(claudeDirId).ask(question);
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

  private appServer(home: string): StartAppServer {
    if (this.deps.startAppServer) return this.deps.startAppServer();
    const override = this.deps.codexPath?.() ?? '';
    const path = findCodex({ override });
    if (path === null) {
      throw new CodexUnavailableError(override.trim()
        ? `There is no Codex to run at ${override.trim()}.`
        : 'Codex was not found on this computer.', 'not_found');
    }
    return startAppServer({ path, env: codexEnv(process.env, home) });
  }
}
