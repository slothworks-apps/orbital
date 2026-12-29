import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexEnv, connect, greet, startAppServer, type AppServer, type StartAppServer } from '../../src/providers/codex/process.js';
import { UsageFiles, type UsageSource } from '../../src/providers/codex/usage.js';
import type { IssueToolServer } from '../../src/providers/toolServer.js';
import { OutputLog } from '../recordings/output.js';
import type { Wait } from '../recordings/stage.js';
import { accountEnv, startAccount, type AccountServer } from './account.js';
import { configFor, startModel, usersMcpServers, type CallTool, type ModelServer } from './model.js';
import { cleaned, type Entry } from './recording.js';
import { TOOLS_TOKEN } from './replay.js';
import { RUN_FOR_REAL, callTool } from './tools.js';
import { play, type CodexSide, type Scenario } from './stage.js';

/** No single wait of these scenarios is anywhere near this long. */
const GIVE_UP_AFTER_MS = 30_000;

type Unnumbered<E = Entry> = E extends unknown ? Omit<E, 'n' | 't'> : never;

/** The real Codex, with everything that crosses its stdio written down. */
class Live implements CodexSide {
  readonly files: Entry[][] = [];
  private readonly servers: AppServer[] = [];
  private n = 0;
  /** Writes down what the last process has to do with. */
  private note: (entry: Unnumbered) => void = () => {};

  readonly usage: UsageSource;

  constructor(
    private readonly start: StartAppServer, private readonly model: ModelServer, private readonly log: OutputLog, private readonly began: number,
    codexHome: string, private readonly account: AccountServer | null,
  ) {
    const files = new UsageFiles();
    this.usage = {
      of: async (_home, thread) => {
        const responses = await files.of(codexHome, thread);
        this.note({ from: 'codex', took: { thread, responses } });
        return responses;
      },
      modelsOf: (_home, thread) => files.modelsOf(codexHome, thread),
    };
  }

  issueToolServer: IssueToolServer = (_sessionId, { tools }, opts) => {
    const { note } = this;
    const run: CallTool = (name, args, meta) => {
      if (!RUN_FOR_REAL.has(name)) return null;
      note({ from: 'codex', call: { name, args, ...(meta ? { meta } : {}) } });
      return callTool(tools, opts, { name, args, meta }).then((answer) => {
        note({ from: 'orbital', answer });
        return answer;
      });
    };
    this.model.serveTools(tools.map(({ name }) => name), TOOLS_TOKEN, run);
    return { url: `http://127.0.0.1:${this.model.port}/mcp`, token: TOOLS_TOKEN, revoke: () => {} };
  };

  startAppServer(): StartAppServer {
    return (onLine) => {
      const entries: Entry[] = [];
      this.files.push(entries);
      const note = (entry: Unnumbered) => { entries.push({ n: ++this.n, t: Date.now() - this.began, ...entry }); };
      this.note = note;
      const server = this.start((line) => {
        note({ from: 'codex', message: JSON.parse(line) });
        onLine(line);
      });
      this.servers.push(server);
      const exited = server.exited.then((how) => {
        note({ from: 'codex', exit: how.why });
        return how;
      });
      return {
        exited,
        write: (line) => {
          note({ from: 'orbital', message: JSON.parse(line) });
          server.write(line);
        },
        end: () => {
          note({ from: 'orbital', end: true });
          server.end();
        },
        kill: () => server.kill(),
      };
    };
  }

  async browse(authUrl: string): Promise<void> {
    await this.account!.browse(authUrl);
  }

  accountIs(does: { as?: string; renews?: boolean }): void {
    if (does.as !== undefined) this.account!.as(does.as);
    if (does.renews !== undefined) this.account!.renews(does.renews);
  }

  crash(): void {
    this.servers[this.servers.length - 1].kill();
  }

  /** Every process gone, whatever became of the scenario. */
  async over(): Promise<void> {
    for (const server of this.servers) server.end();
    const late = setTimeout(() => { for (const server of this.servers) server.kill(); }, GIVE_UP_AFTER_MS);
    await Promise.all(this.servers.map(({ exited }) => exited));
    clearTimeout(late);
  }

  ready(what: string, unheard: boolean): Promise<void> {
    if (unheard) this.note({ from: 'scenario', does: what });
    return Promise.resolve();
  }

  until<T>(wait: Wait<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      let stop = () => {};
      const look = () => {
        const found = wait.find();
        if (!found) return false;
        stop();
        found.take();
        resolve(found.value);
        return true;
      };
      if (look()) return;
      const late = setTimeout(() => {
        stop();
        reject(new Error(`gave up waiting for ${wait.what}\n${this.log.tail()}`));
      }, GIVE_UP_AFTER_MS);
      const off = this.log.onChange(look);
      stop = () => {
        clearTimeout(late);
        off();
      };
    });
  }
}

/** Codex looks for its account and its plugins by itself: nothing it asks for gets past this computer. */
export const NO_NETWORK = {
  ...Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy'].map((name) => [name, 'http://127.0.0.1:9'])),
  NO_PROXY: '127.0.0.1,localhost',
};

/** Installs hooks the way a person does: Codex runs none that was not looked at and trusted. */
async function trustHooks(start: StartAppServer, codexHome: string, cwd: string, hooks: Record<string, string>): Promise<void> {
  const installed = Object.entries(hooks).map(([event, command]) => [event, [{ hooks: [{ type: 'command', command }] }]]);
  writeFileSync(join(codexHome, 'hooks.json'), JSON.stringify({ hooks: Object.fromEntries(installed) }));
  const { rpc, server } = connect(start, { notification: () => {}, request: () => null });
  try {
    await greet(rpc);
    const { data } = await rpc.call('hooks/list', { cwds: [cwd] }) as { data: { hooks: { key: string; currentHash: string }[] }[] };
    const trusted = data[0].hooks.map(({ key, currentHash }) => [key, { trusted_hash: currentHash }]);
    await rpc.call('config/batchWrite', { edits: [{ keyPath: 'hooks.state', value: Object.fromEntries(trusted), mergeStrategy: 'upsert' }] });
  } finally {
    server.end();
    await server.exited;
  }
}

/** Plays a scenario with the Codex at `path` and the made-up model, in folders of its own, and answers with the cleaned recording. */
export async function playLive(scenario: Scenario, path: string): Promise<{ files: Entry[][]; log: OutputLog; cwd: string; codexHome: string }> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'codex-recording-')));
  const [cwd, codexHome] = [join(folder, 'project'), join(folder, 'codex')];
  mkdirSync(cwd);
  mkdirSync(codexHome);
  mkdirSync(join(folder, 'tmp'));
  for (const [name, content] of Object.entries(scenario.files ?? {})) writeFileSync(join(cwd, name), content);
  const model = await startModel(scenario.model);
  const account = scenario.account ? await startAccount() : null;
  const servers = scenario.mcpServers ? usersMcpServers(model.port) : '';
  writeFileSync(join(codexHome, 'config.toml'), `${scenario.config ?? ''}\n${configFor(model.port, account?.origin)}${servers}`);
  for (const [name, body] of Object.entries(scenario.skills ?? {})) {
    mkdirSync(join(codexHome, 'skills', name), { recursive: true });
    writeFileSync(join(codexHome, 'skills', name, 'SKILL.md'), body);
  }
  // A home of its own too: nothing of the person who records is read or written.
  const env = {
    ...codexEnv(process.env, codexHome), HOME: codexHome, MADE_UP_KEY: 'none', ...NO_NETWORK, ...(account ? accountEnv(account.origin) : {}),
    // Codex's sandbox leaves it open, and the folders here would be in it.
    TMPDIR: join(folder, 'tmp'),
  };
  if (scenario.hooks) await trustHooks(startAppServer({ path, env }), codexHome, cwd, scenario.hooks);
  const log = new OutputLog();
  const began = Date.now();
  const live = new Live(startAppServer({ path, env }), model, log, began, codexHome, account);
  try {
    await play(scenario, live, log, cwd);
  } finally {
    await live.over();
    model.close();
    account?.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  return { files: cleaned(live.files, { cwd, codexHome, origins: [`http://127.0.0.1:${model.port}`, ...(account ? [account.origin] : [])], began }), log, cwd, codexHome };
}
