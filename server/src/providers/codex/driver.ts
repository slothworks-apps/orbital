import { NO_CAPABILITIES, type Capabilities } from '@orbital/shared/providers';
import type { ImageWriter } from '../../images/store.js';
import type { DriverModes } from '../modes.js';
import type { DriverHistory, DriverHost, DriverSession, DriverStart, ProviderDriver } from '../types.js';
import { CodexReader, historyPage } from './history.js';
import { readModels } from './models.js';
import { CODEX_MODES, readModes } from './modes.js';
import { CodexUnavailableError, codexEnv, findCodex, startAppServer, type StartAppServer } from './process.js';
import type { CodexModel } from './protocol.js';
import { DisconnectedError } from './rpc.js';
import { CodexSession } from './session.js';

/** What `sessions.provider` says of a session on Codex. */
export const CODEX_PROVIDER = 'codex';

export interface CodexDriverDeps {
  /** The path to `codex` from the settings; empty or absent, the one on the PATH. */
  codexPath?: () => string;
  /** The Codex directory (`CODEX_HOME`); absent, Codex's own default. */
  codexHome?: () => string | undefined;
  /** Where the images in a conversation read from Codex are kept. */
  images?: ImageWriter;
  /** Starts the process: a recording in tests. */
  startAppServer?: () => StartAppServer;
}

/** Runs sessions on `codex app-server`, one process each. */
export class CodexDriver implements ProviderDriver {
  readonly id = CODEX_PROVIDER;
  /** What the first part has (spec 2026-12-29-codex-a-working-session-design § What the user gets). */
  readonly capabilities: Capabilities = { ...NO_CAPABILITIES, setModel: true };
  readonly history: DriverHistory;
  private known: DriverModes = CODEX_MODES;
  private readonly sessions = new Set<CodexSession>();
  /** One reader per Codex directory. */
  private readonly readers = new Map<string, CodexReader>();

  constructor(private readonly deps: CodexDriverDeps = {}) {
    this.history = {
      page: async ({ providerSessionId }, request) => {
        const running = [...this.sessions].find((session) => session.holds(providerSessionId));
        if (running) {
          try {
            return await running.history(request);
          } catch (error) {
            // It ended with the question on its way; the reader has what it wrote.
            if (!(error instanceof DisconnectedError)) throw error;
          }
        }
        return this.reader().ask((rpc) => historyPage(rpc, providerSessionId, request, deps.images));
      },
    };
  }

  /** The last modes Codex told of (`loadModes`), or the ones every Codex has. */
  get modes(): DriverModes {
    return this.known;
  }

  start(start: DriverStart, host: DriverHost): DriverSession {
    const session = new CodexSession(start, host, () => this.appServer());
    this.sessions.add(session);
    void session.exited.then(() => this.sessions.delete(session));
    return session;
  }

  /** The models of the installed Codex. Rejects with the reason where there is none to ask. */
  models(): Promise<CodexModel[]> {
    return this.reader().ask(readModels);
  }

  /** Asks the installed Codex which modes its settings allow, and offers those from here on. */
  async loadModes(cwd?: string): Promise<DriverModes> {
    this.known = await this.reader().ask((rpc) => readModes(rpc, cwd));
    return this.known;
  }

  /** Ends what the driver keeps running for itself. The sessions are the Runner's to end. */
  dispose(): void {
    for (const reader of this.readers.values()) reader.end();
    this.readers.clear();
  }

  private reader(): CodexReader {
    const home = this.deps.codexHome?.() ?? '';
    let reader = this.readers.get(home);
    if (!reader) {
      reader = new CodexReader(() => this.appServer(home));
      this.readers.set(home, reader);
    }
    return reader;
  }

  private appServer(home = this.deps.codexHome?.()): StartAppServer {
    if (this.deps.startAppServer) return this.deps.startAppServer();
    const override = this.deps.codexPath?.() ?? '';
    const path = findCodex({ override });
    if (path === null) {
      throw new CodexUnavailableError(override.trim()
        ? `There is no Codex to run at ${override.trim()}.`
        : 'Codex was not found on this computer.');
    }
    return startAppServer({ path, env: codexEnv(process.env, home) });
  }
}
