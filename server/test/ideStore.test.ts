import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  IdeStore,
  IDE_RECONNECT_MAX_MS,
  IDE_RECONNECT_MIN_MS,
  IDE_RECONNECT_STABLE_MS,
  IDE_SELECTION_COALESCE_MS,
} from '../src/ide/store.js';
import {
  CLOSE_TAB_TOOL,
  DIAGNOSTICS_TOOL,
  OPEN_DIFF_TOOL,
  OPEN_EDITORS_TOOL,
  OPEN_FILES_TOOL,
  OPEN_FILE_TOOL,
  type IdeLock,
} from '../src/ide/protocol.js';
import type { IdeConnection } from '../src/ide/client.js';
import { makeTmpDir } from './tmp.js';

/**
 * The store without an editor. Every test here writes real lock files and
 * drives `applyLockEvent` directly, the way `gitStore.test.ts` drives
 * `applyHeadEvent` — the file watch that normally raises those events is
 * glue, and a suite waiting on filesystem notifications is a flaky one.
 *
 * The socket is the one part of this feature a test cannot own, so it is
 * injected: `FakeConnection` stands in for `IdeSocket` and is driven by hand.
 */
class FakeConnection extends EventEmitter implements IdeConnection {
  tools = new Set<string>([OPEN_FILES_TOOL]);
  answer: string | null = '';
  closed = false;
  /** Every `tools/call` this connection was asked for, in order. */
  calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  /** Per-tool text answers, falling back to `answer`. */
  answers = new Map<string, string | null>();
  /** What `callToolContent` answers with, per tool. */
  content = new Map<string, unknown[] | null>();
  /** Resolves the next `callToolContent` by hand — the blocking `openDiff`. */
  blockContent: ((value: unknown[] | null) => void) | null = null;

  hasTool(name: string): boolean {
    return this.tools.has(name);
  }
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<string | null> {
    this.calls.push({ name, args });
    if (!this.hasTool(name)) return null;
    return this.answers.has(name) ? (this.answers.get(name) ?? null) : this.answer;
  }
  async callToolContent(
    name: string,
    args: Record<string, unknown> = {},
    opts: { signal?: AbortSignal } = {},
  ): Promise<unknown[] | null> {
    this.calls.push({ name, args });
    if (!this.hasTool(name)) return null;
    if (this.content.has(name)) return this.content.get(name) ?? null;
    // The measured `openDiff`: nothing comes back until a human acts, or
    // until the wait is abandoned.
    return new Promise((resolve) => {
      this.blockContent = resolve;
      opts.signal?.addEventListener('abort', () => resolve(null), { once: true });
    });
  }
  close(): void {
    this.closed = true;
  }
}

let claudeDir: string;
let lockDir: string;
let made: Array<{ lock: IdeLock; connection: FakeConnection }>;
let store: IdeStore;

/** One lock on disk, in the shape the JetBrains plugin writes. */
function writeLock(port: number, folders: string[], extra: Record<string, unknown> = {}): string {
  const name = `${port}.lock`;
  writeFileSync(
    join(lockDir, name),
    JSON.stringify({
      workspaceFolders: folders,
      pid: 1,
      ideName: 'WebStorm',
      transport: 'ws',
      authToken: `token-${port}`,
      ...extra,
    }),
  );
  return name;
}

/** A lock, seen by the store, with its editor having finished the handshake. */
function connect(port: number, folders: string[], extra: Record<string, unknown> = {}): FakeConnection {
  store.applyLockEvent(writeLock(port, folders, extra), 'add');
  const entry = made[made.length - 1];
  entry.connection.emit('ready', [...entry.connection.tools]);
  return entry.connection;
}

function selectionAt(filePath: string, line: number, text: string | null): Record<string, unknown> {
  return {
    selection: { start: { line, character: 0 }, end: { line, character: 12 } },
    ...(text === null ? {} : { text }),
    filePath,
  };
}

beforeEach(() => {
  claudeDir = makeTmpDir('ide');
  lockDir = join(claudeDir, 'ide');
  mkdirSync(lockDir, { recursive: true });
  made = [];
  store = new IdeStore({
    claudeDir,
    watch: false,
    connect: (lock) => {
      const connection = new FakeConnection();
      made.push({ lock, connection });
      return connection;
    },
  });
});

afterEach(() => {
  store.close();
  vi.useRealTimers();
});

describe('IdeStore: which editor covers a cwd', () => {
  it('answers null for every directory when no editor is running', () => {
    store.start();
    expect(made).toEqual([]);
    expect(store.locate('/w/a/src')).toBeNull();
    expect(store.cwdsFor('/w/a')).toEqual([]);
  });

  it('names the editor for a cwd inside its workspace, and nothing outside it', () => {
    connect(60108, ['/w/a']);
    expect(store.locate('/w/a/src')).toEqual({
      ideName: 'WebStorm',
      workspaceRoot: '/w/a',
      selection: null,
    });
    expect(store.locate('/w/b')).toBeNull();
    expect(store.locate('/w/a-evil')).toBeNull();
  });

  it('gives a nested workspace to the editor that has it open', () => {
    connect(1, ['/w/a']);
    connect(2, ['/w/a/inner']);
    expect(store.locate('/w/a/inner/src')?.workspaceRoot).toBe('/w/a/inner');
    expect(store.locate('/w/a/src')?.workspaceRoot).toBe('/w/a');
  });

  it('keeps the reverse index, so a change can name the sessions it touches', () => {
    connect(1, ['/w/a']);
    store.locate('/w/a/src');
    store.locate('/w/a/web');
    store.locate('/w/b');
    expect(store.cwdsFor('/w/a').sort()).toEqual(['/w/a/src', '/w/a/web']);
    expect(store.cwdsFor('/w/b')).toEqual([]);
  });

  it('stays null while a lock is on disk but its port has not answered', () => {
    store.applyLockEvent(writeLock(60108, ['/w/a']), 'add');
    expect(made).toHaveLength(1);
    expect(store.locate('/w/a/src')).toBeNull();
  });

  it('reads the locks already on disk when it starts', () => {
    writeLock(60108, ['/w/a']);
    store.start();
    expect(made).toHaveLength(1);
    expect(made[0].lock.port).toBe(60108);
  });
});

describe('IdeStore: locks appearing and disappearing', () => {
  it('republishes the sessions a connecting editor now covers', () => {
    // Asked about before any editor existed, so its null is already cached.
    expect(store.locate('/w/a/src')).toBeNull();
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));
    connect(60108, ['/w/a']);
    expect(seen).toEqual([['/w/a', ['/w/a/src']]]);
    expect(store.locate('/w/a/src')?.ideName).toBe('WebStorm');
  });

  it('drops the editor when its lock goes, and says whose sessions changed', () => {
    const connection = connect(60108, ['/w/a']);
    store.locate('/w/a/src');
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));
    unlinkSync(join(lockDir, '60108.lock'));
    store.applyLockEvent('60108.lock', 'unlink');
    expect(seen).toEqual([['/w/a', ['/w/a/src']]]);
    expect(store.locate('/w/a/src')).toBeNull();
    expect(connection.closed).toBe(true);
  });

  it('drops the editor when the socket closes under it', () => {
    const connection = connect(60108, ['/w/a']);
    expect(store.locate('/w/a/src')).not.toBeNull();
    connection.emit('closed');
    expect(store.locate('/w/a/src')).toBeNull();
  });

  it('connects again while the lock stays, waiting longer each time the editor is taken away', () => {
    vi.useFakeTimers();
    // VS Code closes one client when another connects; the lock is untouched.
    connect(60108, ['/w/a']).emit('closed');
    expect(store.locate('/w/a/src')).toBeNull();

    vi.advanceTimersByTime(IDE_RECONNECT_MIN_MS);
    expect(made).toHaveLength(2);
    made[1].connection.emit('ready', []);
    expect(store.locate('/w/a/src')?.ideName).toBe('WebStorm');

    // Taken away again at once: the wait doubles, so two clients that both
    // retry do not trade the editor several times a second.
    made[1].connection.emit('closed');
    vi.advanceTimersByTime(IDE_RECONNECT_MIN_MS);
    expect(made).toHaveLength(2);
    vi.advanceTimersByTime(IDE_RECONNECT_MIN_MS);
    expect(made).toHaveLength(3);

    // A connection that lasted starts the next wait from the shortest again.
    made[2].connection.emit('ready', []);
    vi.advanceTimersByTime(IDE_RECONNECT_STABLE_MS);
    made[2].connection.emit('closed');
    vi.advanceTimersByTime(IDE_RECONNECT_MIN_MS);
    expect(made).toHaveLength(4);
  });

  it('stops trying once the lock is gone, whether or not the watch said so', () => {
    vi.useFakeTimers();
    const name = writeLock(60108, ['/w/a']);
    connect(60108, ['/w/a']).emit('closed');
    store.applyLockEvent(name, 'unlink');
    vi.advanceTimersByTime(IDE_RECONNECT_MAX_MS);
    expect(made).toHaveLength(1);

    connect(60109, ['/w/b']).emit('closed');
    unlinkSync(join(lockDir, '60109.lock'));
    vi.advanceTimersByTime(IDE_RECONNECT_MAX_MS * 2);
    expect(made).toHaveLength(2);
  });

  it('ignores a lock it cannot act on, and does not retry it', () => {
    writeFileSync(join(lockDir, '60108.lock'), 'half-written {');
    store.applyLockEvent('60108.lock', 'add');
    store.applyLockEvent('60108.lock', 'change');
    writeFileSync(join(lockDir, 'README.txt'), 'not a lock');
    store.applyLockEvent('README.txt', 'add');
    store.applyLockEvent('missing.lock', 'add');
    expect(made).toEqual([]);
    expect(store.locate('/w/a')).toBeNull();
  });

  it('leaves a rewritten lock alone unless it changed, and reconnects when it did', () => {
    connect(60108, ['/w/a']);
    store.applyLockEvent(writeLock(60108, ['/w/a']), 'change');
    expect(made).toHaveLength(1);

    // A reissued token means a different editor session on that port.
    store.applyLockEvent(writeLock(60108, ['/w/a'], { authToken: 'fresh' }), 'change');
    expect(made).toHaveLength(2);
    expect(made[0].connection.closed).toBe(true);
  });
});

describe('IdeStore: the connected editors, for Settings', () => {
  it('lists only editors whose handshake finished, without their token or port', () => {
    store.applyLockEvent(writeLock(1, ['/w/stale']), 'add');
    connect(2, ['/w/b', '/w/c'], { ideName: 'Visual Studio Code' });
    connect(3, ['/w/a']);
    expect(store.connectedEditors()).toEqual([
      { ideName: 'Visual Studio Code', workspaceFolders: ['/w/b', '/w/c'] },
      { ideName: 'WebStorm', workspaceFolders: ['/w/a'] },
    ]);
  });

  it('says the list changed when an editor connects or a connected one goes, and not for a lock that never answered', () => {
    const changes = vi.fn();
    store.on('editors', changes);
    store.applyLockEvent(writeLock(1, ['/w/stale']), 'add');
    store.applyLockEvent('1.lock', 'unlink');
    expect(changes).not.toHaveBeenCalled();
    connect(2, ['/w/a']);
    expect(changes).toHaveBeenCalledTimes(1);
    made[made.length - 1].connection.emit('closed');
    expect(changes).toHaveBeenCalledTimes(2);
    expect(store.connectedEditors()).toEqual([]);
  });

  it('stays quiet about the editors while the store closes', () => {
    connect(1, ['/w/a']);
    connect(2, ['/w/b']);
    const changes = vi.fn();
    store.on('editors', changes);
    store.close();
    expect(changes).not.toHaveBeenCalled();
  });
});

describe('IdeStore: the selection flood', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('publishes once for a burst, and what the burst ended on', () => {
    connect(60108, ['/w/a']);
    store.locate('/w/a/src');
    const seen: string[][] = [];
    store.on('change', (_root: string, cwds: string[]) => seen.push(cwds));

    const connection = made[0].connection;
    for (let line = 0; line < 92; line++) {
      connection.emit('selection', selectionAt('/w/a/x.ts', line, 'text'));
    }
    expect(seen).toEqual([]);

    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    expect(seen).toEqual([['/w/a/src']]);
    expect(store.locate('/w/a/src')?.selection).toEqual({
      filePath: '/w/a/x.ts',
      lineStart: 92,
      lineCount: 1,
      text: 'text',
    });
  });

  it('suppresses a payload identical to the one before it', () => {
    connect(60108, ['/w/a']);
    store.locate('/w/a/src');
    const connection = made[0].connection;
    const seen: string[][] = [];
    store.on('change', (_root: string, cwds: string[]) => seen.push(cwds));

    connection.emit('selection', selectionAt('/w/a/x.ts', 3, 'text'));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    connection.emit('selection', selectionAt('/w/a/x.ts', 3, 'text'));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    expect(seen).toEqual([['/w/a/src']]);

    // A caret move in the same place is still a change: the selection went.
    connection.emit('selection', selectionAt('/w/a/x.ts', 3, null));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    expect(seen).toHaveLength(2);
    expect(store.locate('/w/a/src')?.selection?.text).toBeNull();
  });

  it('ignores a notification it cannot read at all', () => {
    connect(60108, ['/w/a']);
    store.locate('/w/a/src');
    const seen: string[][] = [];
    store.on('change', (_root: string, cwds: string[]) => seen.push(cwds));
    made[0].connection.emit('selection', { filePath: 'relative.ts' });
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    expect(seen).toEqual([]);
  });
});

describe('IdeStore: two editors on one project', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  /** WebStorm first, then VS Code, both on `/w/a`. */
  function connectBoth(): { webstorm: FakeConnection; vscode: FakeConnection } {
    const webstorm = connect(60108, ['/w/a']);
    vi.advanceTimersByTime(1);
    const vscode = connect(17265, ['/w/a'], { ideName: 'Visual Studio Code' });
    return { webstorm, vscode };
  }

  it('gives the project to the editor that opened it last', () => {
    connectBoth();
    expect(store.locate('/w/a/src')?.ideName).toBe('Visual Studio Code');
  });

  it('moves the project to the editor someone selects in, and says so', () => {
    const { webstorm } = connectBoth();
    store.locate('/w/a/src');
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));

    webstorm.emit('selection', selectionAt('/w/a/x.ts', 3, 'text'));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    expect(seen).toEqual([['/w/a', ['/w/a/src']]]);
    expect(store.locate('/w/a/src')).toMatchObject({
      ideName: 'WebStorm',
      selection: { filePath: '/w/a/x.ts', text: 'text' },
    });
  });

  it('says so when an editor takes back a project another one was standing in for', () => {
    const { vscode } = connectBoth();
    vscode.emit('closed');
    expect(store.locate('/w/a/src')?.ideName).toBe('WebStorm');
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));
    // VS Code comes back on a new port, as it does after a restart.
    connect(17266, ['/w/a'], { ideName: 'Visual Studio Code' });
    expect(seen).toEqual([['/w/a', ['/w/a/src']]]);
    expect(store.locate('/w/a/src')?.ideName).toBe('Visual Studio Code');
  });

  it('hands the project to the other editor when the one holding it quits', () => {
    const { webstorm, vscode } = connectBoth();
    webstorm.emit('selection', selectionAt('/w/a/x.ts', 3, 'from webstorm'));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    vscode.emit('selection', selectionAt('/w/a/y.ts', 5, 'from vscode'));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    store.locate('/w/a/src');
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));

    vscode.emit('closed');
    expect(seen).toEqual([['/w/a', ['/w/a/src']]]);
    expect(store.locate('/w/a/src')).toMatchObject({
      ideName: 'WebStorm',
      selection: { text: 'from webstorm' },
    });

    webstorm.emit('closed');
    expect(store.locate('/w/a/src')).toBeNull();
  });

  it('lists every editor on the project, the one holding it first, and none for another project', () => {
    const { webstorm } = connectBoth();
    expect(store.editors('/w/a/src')).toEqual([
      { id: '17265', ideName: 'Visual Studio Code', workspaceRoot: '/w/a' },
      { id: '60108', ideName: 'WebStorm', workspaceRoot: '/w/a' },
    ]);
    webstorm.emit('selection', selectionAt('/w/a/x.ts', 3, 'text'));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    expect(store.editors('/w/a/src').map((e) => e.ideName)).toEqual(['WebStorm', 'Visual Studio Code']);
    expect(store.editors('/w/b')).toEqual([]);
  });

  it('leaves out an editor whose port has not answered yet', () => {
    connect(60108, ['/w/a']);
    store.applyLockEvent(writeLock(17265, ['/w/a'], { ideName: 'Visual Studio Code' }), 'add');
    expect(store.editors('/w/a').map((e) => e.ideName)).toEqual(['WebStorm']);
  });

  it('opens a file in the editor it is asked to, and that editor then holds the project', async () => {
    const { webstorm, vscode } = connectBoth();
    for (const connection of [webstorm, vscode]) connection.tools.add(OPEN_FILE_TOOL);
    store.locate('/w/a/src');
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));

    expect(await store.openFile('/w/a/src', '/w/a/src/x.ts', null, '60108')).toBe(true);
    expect(webstorm.calls.at(-1)?.name).toBe(OPEN_FILE_TOOL);
    expect(vscode.calls.some((call) => call.name === OPEN_FILE_TOOL)).toBe(false);
    expect(store.locate('/w/a/src')?.ideName).toBe('WebStorm');
    expect(seen).toEqual([['/w/a', ['/w/a/src']]]);

    // Without an id, the last used — now WebStorm — as before.
    await store.openFile('/w/a/src', '/w/a/src/y.ts');
    expect(webstorm.calls.at(-1)?.args).toMatchObject({ filePath: '/w/a/src/y.ts' });
  });

  it('refuses an editor id that is unknown, or whose editor has another project open', async () => {
    const { vscode } = connectBoth();
    const other = connect(50000, ['/w/b']);
    for (const connection of [vscode, other]) connection.tools.add(OPEN_FILE_TOOL);
    expect(await store.openFile('/w/a', '/w/a/x.ts', null, '1')).toBe(false);
    expect(await store.openFile('/w/a', '/w/a/x.ts', null, '50000')).toBe(false);
    expect(other.calls).toHaveLength(0);
  });

  it('does not hand the project over when the chosen editor failed to open the file', async () => {
    const { webstorm } = connectBoth();
    // WebStorm lacks the tool, so the call answers null.
    expect(await store.openFile('/w/a', '/w/a/x.ts', null, '60108')).toBe(false);
    expect(webstorm.calls.at(-1)?.name).toBe(OPEN_FILE_TOOL);
    expect(store.locate('/w/a')?.ideName).toBe('Visual Studio Code');
  });

  it('says so when an editor that did not hold the project goes', () => {
    const { webstorm } = connectBoth();
    store.locate('/w/a/src');
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));
    webstorm.emit('closed');
    expect(seen).toEqual([['/w/a', ['/w/a/src']]]);
    expect(store.editors('/w/a/src').map((e) => e.ideName)).toEqual(['Visual Studio Code']);
  });

  it('closes a diff tab in the editor that opened it, wherever the project went since', async () => {
    const { webstorm, vscode } = connectBoth();
    for (const connection of [webstorm, vscode]) {
      connection.tools.add(OPEN_DIFF_TOOL);
      connection.tools.add(CLOSE_TAB_TOOL);
    }
    const pending = store.openDiff(
      '/w/a',
      { oldPath: '/w/a/x.ts', newPath: '/w/a/x.ts', contents: 'new', tabName: 'tab' },
      new AbortController().signal,
    );
    // Someone selects in WebStorm while the review waits in VS Code.
    webstorm.emit('selection', selectionAt('/w/a/x.ts', 3, 'text'));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    vscode.blockContent?.([{ type: 'text', text: 'DIFF_REJECTED' }]);
    await pending;
    expect(vscode.calls.some((call) => call.name === CLOSE_TAB_TOOL)).toBe(true);
    expect(webstorm.calls.some((call) => call.name === CLOSE_TAB_TOOL)).toBe(false);
  });
});

describe('IdeStore: editors on nested folders', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('says so when an editor on a parent folder comes and goes, though the session root stays', () => {
    connect(60108, ['/repo/web']);
    store.locate('/repo/web/src');
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));

    const parent = connect(17265, ['/repo'], { ideName: 'Visual Studio Code' });
    expect(seen).toEqual([['/repo/web', ['/repo/web/src']]]);
    expect(store.editors('/repo/web/src').map((e) => e.ideName)).toEqual(['WebStorm', 'Visual Studio Code']);

    seen.length = 0;
    parent.emit('closed');
    expect(seen).toEqual([['/repo/web', ['/repo/web/src']]]);
    expect(store.editors('/repo/web/src').map((e) => e.ideName)).toEqual(['WebStorm']);
  });

  it('says so when an editor on a child folder goes, for a session at the parent', () => {
    connect(60108, ['/repo']);
    const child = connect(17265, ['/repo/web'], { ideName: 'Visual Studio Code' });
    store.locate('/repo/web/src');
    store.locate('/repo/docs');
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));
    child.emit('closed');
    // `/repo/web/src` falls back to `/repo`; `/repo/docs` never had the child editor.
    expect(seen).toEqual([['/repo', ['/repo/web/src']]]);
  });

  it('says so when using an editor reorders the list without moving the holder', () => {
    connect(60108, ['/repo/web']);
    vi.advanceTimersByTime(1);
    const older = connect(17265, ['/repo'], { ideName: 'Visual Studio Code' });
    vi.advanceTimersByTime(1);
    connect(17266, ['/repo'], { ideName: 'Cursor' });
    store.locate('/repo/web/src');
    expect(store.editors('/repo/web/src').map((e) => e.ideName)).toEqual(['WebStorm', 'Cursor', 'Visual Studio Code']);
    const seen: Array<[string, string[]]> = [];
    store.on('change', (root: string, cwds: string[]) => seen.push([root, cwds]));

    older.emit('selection', selectionAt('/repo/x.ts', 3, 'text'));
    vi.advanceTimersByTime(IDE_SELECTION_COALESCE_MS);
    expect(store.locate('/repo/web/src')?.ideName).toBe('WebStorm');
    expect(store.editors('/repo/web/src').map((e) => e.ideName)).toEqual(['WebStorm', 'Visual Studio Code', 'Cursor']);
    expect(seen).toEqual([['/repo/web', ['/repo/web/src']]]);
  });
});

describe('IdeStore: open files', () => {
  it('lists the editor tabs inside the session sandbox, in the editor order', async () => {
    const connection = connect(60108, ['/w/a']);
    connection.answer = ['/w/a/src/z.ts', '/w/a/README.md', '/w/b/other.ts', '  '].join('\n');
    expect(await store.openFiles('/w/a')).toEqual(['/w/a/src/z.ts', '/w/a/README.md']);
    // The session's cwd is the sandbox, not the workspace root.
    expect(await store.openFiles('/w/a/src')).toEqual(['/w/a/src/z.ts']);
  });

  it('reads VS Code tabs, which come as JSON under another tool name', async () => {
    const connection = connect(17265, ['/w/a'], { ideName: 'Visual Studio Code' });
    connection.tools = new Set([OPEN_EDITORS_TOOL]);
    connection.answer = JSON.stringify({
      tabs: [{ fileName: '/w/a/src/z.ts' }, { fileName: '/w/b/other.ts' }, { uri: 'file:///w/a/README.md' }],
    });
    expect(await store.openFiles('/w/a')).toEqual(['/w/a/src/z.ts', '/w/a/README.md']);
    expect(connection.calls.at(-1)?.name).toBe(OPEN_EDITORS_TOOL);
  });

  it('answers null when no editor covers the cwd', async () => {
    connect(60108, ['/w/a']);
    expect(await store.openFiles('/w/b')).toBeNull();
  });

  it('answers null when the connected editor does not list the tool', async () => {
    const connection = connect(60108, ['/w/a']);
    connection.tools.clear();
    expect(await store.openFiles('/w/a')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Talking back to the editor (spec § Talking back to the editor)
// ---------------------------------------------------------------------------

/** An editor with every outbound tool listed, covering `/w/a`. */
function connectSpeaking(folders = ['/w/a']): FakeConnection {
  const connection = connect(60108, folders);
  for (const tool of [OPEN_FILE_TOOL, DIAGNOSTICS_TOOL, OPEN_DIFF_TOOL, CLOSE_TAB_TOOL]) {
    connection.tools.add(tool);
  }
  return connection;
}

describe('IdeStore: opening a file in the editor', () => {
  it('sends the line as the text that starts it, with an end that puts a caret there', async () => {
    const workspace = makeTmpDir('ide-ws');
    const file = join(workspace, 'x.ts');
    writeFileSync(file, ['a', '}', 'b', '}', 'c'].join('\n'));
    const connection = connectSpeaking([workspace]);
    expect(await store.openFile(workspace, file, 4)).toBe(true);
    const args = connection.calls.at(-1)?.args as { startText: string; endText: string };
    expect(args.startText).toBe('}\nc');
    // VS Code selects up to `endText`, or sets a caret when it is not there:
    // so the end is something the file does not hold.
    expect(args.endText).not.toBe('');
    expect(['a', '}', 'b', '}', 'c'].join('\n').includes(args.endText)).toBe(false);
  });

  it('falls back to selecting the run when the file holds the caret sentinel too', async () => {
    const workspace = makeTmpDir('ide-ws');
    const file = join(workspace, 'x.bin.ts');
    writeFileSync(file, 'a\nb\n' + 'x'.repeat(10_000) + '\u0000');
    const connection = connectSpeaking([workspace]);
    await store.openFile(workspace, file, 2);
    expect(connection.calls.at(-1)?.args).toEqual({ filePath: file, startText: 'b', endText: '' });
  });

  it('opens a file it cannot read without a line', async () => {
    const connection = connectSpeaking();
    expect(await store.openFile('/w/a', '/w/a/src/x.ts', 88)).toBe(true);
    expect(connection.calls.at(-1)?.args).toEqual({ filePath: '/w/a/src/x.ts', startText: '', endText: '' });
  });

  it('asks for no line when there is none to ask for', async () => {
    const connection = connectSpeaking();
    const none = { filePath: '/w/a/src/x.ts', startText: '', endText: '' };
    await store.openFile('/w/a', '/w/a/src/x.ts');
    expect(connection.calls.at(-1)?.args).toEqual(none);
    // A line that is not a line is the same as none at all.
    await store.openFile('/w/a', '/w/a/src/x.ts', 0);
    expect(connection.calls.at(-1)?.args).toEqual(none);
  });

  it('refuses a path outside the session sandbox without calling the editor', async () => {
    const connection = connectSpeaking();
    const before = connection.calls.length;
    // Orbital will not READ this path for the session, so it does not ask an
    // editor to open it on the session's behalf either.
    expect(await store.openFile('/w/a', '/w/b/secret.ts')).toBe(false);
    expect(connection.calls).toHaveLength(before);
  });

  it('answers false with no editor, and with an editor that lacks the tool', async () => {
    const connection = connectSpeaking();
    expect(await store.openFile('/w/b', '/w/b/x.ts')).toBe(false);
    connection.tools.delete(OPEN_FILE_TOOL);
    expect(await store.openFile('/w/a', '/w/a/x.ts')).toBe(false);
  });
});

describe('IdeStore: the editor’s own findings', () => {
  const ANSWER = JSON.stringify([
    { uri: 'file:///w/a/src/x.ts', diagnostics: [{ message: 'boom', severity: 'Error' }] },
    { uri: 'file:///w/b/other.ts', diagnostics: [{ message: 'not ours', severity: 'Error' }] },
  ]);

  it('drops findings outside the session sandbox', async () => {
    const connection = connectSpeaking();
    connection.answers.set(DIAGNOSTICS_TOOL, ANSWER);
    const found = await store.diagnostics('/w/a');
    expect(found?.map((d) => d.filePath)).toEqual(['/w/a/src/x.ts']);
  });

  it('asks about one file when given one, as a URI', async () => {
    const connection = connectSpeaking();
    connection.answers.set(DIAGNOSTICS_TOOL, ANSWER);
    await store.diagnostics('/w/a', '/w/a/src/x.ts');
    expect(connection.calls.at(-1)).toMatchObject({
      name: DIAGNOSTICS_TOOL,
      args: { uri: 'file:///w/a/src/x.ts' },
    });
  });

  it('answers null for no editor, a path outside the sandbox, and a missing tool', async () => {
    const connection = connectSpeaking();
    connection.answers.set(DIAGNOSTICS_TOOL, ANSWER);
    expect(await store.diagnostics('/w/b')).toBeNull();
    expect(await store.diagnostics('/w/a', '/w/b/other.ts')).toBeNull();
    connection.tools.delete(DIAGNOSTICS_TOOL);
    expect(await store.diagnostics('/w/a')).toBeNull();
  });
});

describe('IdeStore: the diff tab', () => {
  const ARGS = {
    oldPath: '/w/a/src/x.ts',
    newPath: '/w/a/src/x.ts',
    contents: 'next',
    tabName: 'x.ts · Orbital (abc123)',
  };

  it('names both sides of the file and the tab, and reads the verdict back', async () => {
    const connection = connectSpeaking();
    connection.content.set(OPEN_DIFF_TOOL, [
      { type: 'text', text: 'FILE_SAVED' },
      { type: 'text', text: 'hand edited' },
    ]);
    const outcome = await store.openDiff('/w/a', ARGS, new AbortController().signal);
    expect(outcome).toEqual({ kind: 'saved', contents: 'hand edited' });
    expect(connection.calls.find((c) => c.name === OPEN_DIFF_TOOL)?.args).toEqual({
      old_file_path: ARGS.oldPath,
      new_file_path: ARGS.newPath,
      new_file_contents: 'next',
      tab_name: ARGS.tabName,
    });
  });

  it('drops the tab whatever happened, so no review outlives its decision', async () => {
    const connection = connectSpeaking();
    connection.content.set(OPEN_DIFF_TOOL, [{ type: 'text', text: 'DIFF_REJECTED' }]);
    await store.openDiff('/w/a', ARGS, new AbortController().signal);
    expect(connection.calls.at(-1)).toEqual({
      name: CLOSE_TAB_TOOL,
      args: { tab_name: ARGS.tabName },
    });
  });

  it('abandons the wait when the verdict came from somewhere else, and still drops the tab', async () => {
    const connection = connectSpeaking();
    // No scripted answer: the call blocks, exactly as the real one does.
    const controller = new AbortController();
    const pending = store.openDiff('/w/a', ARGS, controller.signal);
    controller.abort();
    expect(await pending).toBeNull();
    expect(connection.calls.at(-1)?.name).toBe(CLOSE_TAB_TOOL);
  });

  it('answers null with no editor, a path outside the sandbox, or no such tool', async () => {
    const connection = connectSpeaking();
    connection.content.set(OPEN_DIFF_TOOL, [{ type: 'text', text: 'DIFF_REJECTED' }]);
    const signal = new AbortController().signal;
    expect(await store.openDiff('/w/b', ARGS, signal)).toBeNull();
    expect(
      await store.openDiff('/w/a', { ...ARGS, oldPath: '/w/b/x.ts' }, signal),
    ).toBeNull();
    connection.tools.delete(OPEN_DIFF_TOOL);
    expect(await store.openDiff('/w/a', ARGS, signal)).toBeNull();
  });

  it('reports which tools the editor listed, so a feature can simply not appear', () => {
    const connection = connectSpeaking();
    expect(store.supports('/w/a', OPEN_DIFF_TOOL)).toBe(true);
    expect(store.supports('/w/b', OPEN_DIFF_TOOL)).toBe(false);
    connection.tools.delete(OPEN_DIFF_TOOL);
    expect(store.supports('/w/a', OPEN_DIFF_TOOL)).toBe(false);
  });
});
