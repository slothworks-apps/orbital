import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexEnv, startAppServer, type AppServer, type StartAppServer } from '../../src/providers/codex/process.js';
import type { IssueToolServer } from '../../src/providers/toolServer.js';
import { OutputLog } from '../recordings/output.js';
import type { Wait } from '../recordings/stage.js';
import { configFor, startModel, type ModelServer } from './model.js';
import { cleaned, type Entry } from './recording.js';
import { TOOLS_TOKEN } from './replay.js';
import { play, type CodexSide, type Scenario } from './stage.js';

/** No single wait of these scenarios is anywhere near this long. */
const GIVE_UP_AFTER_MS = 30_000;

type Unnumbered<E = Entry> = E extends unknown ? Omit<E, 'n' | 't'> : never;

/** The real Codex, with everything that crosses its stdio written down. */
class Live implements CodexSide {
  readonly files: Entry[][] = [];
  private readonly servers: AppServer[] = [];
  private n = 0;

  constructor(
    private readonly start: StartAppServer, private readonly model: ModelServer, private readonly log: OutputLog, private readonly began: number,
  ) {}

  issueToolServer: IssueToolServer = (_sessionId, { tools }) => {
    this.model.serveTools(tools.map(({ name }) => name), TOOLS_TOKEN);
    return { url: `http://127.0.0.1:${this.model.port}/mcp`, token: TOOLS_TOKEN, revoke: () => {} };
  };

  startAppServer(): StartAppServer {
    return (onLine) => {
      const entries: Entry[] = [];
      this.files.push(entries);
      const note = (entry: Unnumbered) => { entries.push({ n: ++this.n, t: Date.now() - this.began, ...entry }); };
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

  async ready(): Promise<void> {}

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

/** Plays a scenario with the Codex at `path` and the made-up model, in folders of its own, and answers with the cleaned recording. */
export async function playLive(scenario: Scenario, path: string): Promise<{ files: Entry[][]; log: OutputLog; cwd: string }> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'codex-recording-')));
  const [cwd, codexHome] = [join(folder, 'project'), join(folder, 'codex')];
  mkdirSync(cwd);
  mkdirSync(codexHome);
  for (const [name, content] of Object.entries(scenario.files ?? {})) writeFileSync(join(cwd, name), content);
  const model = await startModel(scenario.model);
  writeFileSync(join(codexHome, 'config.toml'), configFor(model.port));
  // A home of its own too: nothing of the person who records is read or written.
  const env = { ...codexEnv(process.env, codexHome), HOME: codexHome, MADE_UP_KEY: 'none' };
  const log = new OutputLog();
  const began = Date.now();
  const live = new Live(startAppServer({ path, env }), model, log, began);
  try {
    await play(scenario, live, log, cwd);
  } finally {
    await live.over();
    model.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  return { files: cleaned(live.files, { cwd, codexHome, origin: `http://127.0.0.1:${model.port}`, began }), log, cwd };
}
