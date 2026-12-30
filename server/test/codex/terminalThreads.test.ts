import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RpcClient } from '../../src/providers/codex/rpc.js';
import { TerminalThreads, lockedInodes, turnRunsIn } from '../../src/providers/codex/terminalThreads.js';

/** What a recording cannot hold: the files another program's Codex leaves, and who has them open. */

const MINE = '01a2c39e-f5c5-7510-954f-7d2fef04fa72';
const THEIRS = '01a2c39e-f5de-79e2-840f-3e8b97ea344d';
const AGENT = '01a2c39e-f739-7601-89c1-ab0afd05f76f';

let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'codex-terminal-'))); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const mark = (type: string) => `${JSON.stringify({ type: 'event_msg', payload: { type } })}\n`;
const file = (id: string) => join(home, 'sessions', `rollout-2026-12-29T11-00-00-${id}.jsonl`);
const lock = (id: string) => join(home, 'thread-writer-locks', `${id}.lock`);

function folders() {
  mkdirSync(join(home, 'sessions'));
  mkdirSync(join(home, 'thread-writer-locks'));
}

function threads(listed: object[], runs: (id: string) => boolean = () => false) {
  const asked: any[] = [];
  const rpc = { call: (_method: string, params: any) => {
    asked.push(params);
    return Promise.resolve({ data: listed, nextCursor: null });
  } } as unknown as RpcClient;
  return { asked, of: new TerminalThreads({ ask: (_dir, question) => question(rpc), homeOf: () => home, runs }) };
}

const thread = (id: string, more: object = {}) => ({
  id, cwd: '/p', preview: 'hello', originator: 'codex-tui', source: 'vscode', createdAt: 100, updatedAt: 200, path: file(id), ...more,
});

describe('where the last turn of a thread stands', () => {
  it('is read off the last line that marks one, not off one that quotes it', () => {
    const quoted = JSON.stringify({ type: 'response_item', payload: { output: mark('task_started') } });
    expect(turnRunsIn([mark('task_started'), mark('task_complete'), quoted])).toBe(false);
    expect(turnRunsIn([mark('task_complete'), mark('task_started'), '{"type":"event_msg","payl'])).toBe(true);
    expect(turnRunsIn([mark('task_started'), mark('turn_aborted')])).toBe(false);
    expect(turnRunsIn([quoted])).toBeNull();
  });
});

describe('the sessions of a terminal', () => {
  it('are the threads of people, without Orbital’s own unless one is asked for by its id', async () => {
    folders();
    const listed = [thread(THEIRS), thread(MINE, { originator: 'orbital' }), thread(AGENT, { parentThreadId: THEIRS })];
    const { of } = threads(listed);
    expect((await of.list()).map((it) => it.providerSessionId)).toEqual([THEIRS]);
    expect((await of.list({ ids: [MINE] })).map((it) => it.providerSessionId)).toEqual([THEIRS, MINE]);
    expect((await threads(listed, (id) => id === THEIRS).of.list())).toEqual([]);
  });

  // By who has the file open; Linux goes by who has it locked, which Node cannot do.
  it.runIf(process.platform === 'darwin')('work while a program has them and a turn runs, and a lock left behind is nobody’s', async () => {
    folders();
    // The beginning of the turn is further back than one look reaches.
    writeFileSync(file(THEIRS), `${mark('task_complete')}${mark('task_started')}${`${'x'.repeat(1000)}\n`.repeat(600)}`);
    writeFileSync(lock(THEIRS), '');
    const { of } = threads([thread(THEIRS)]);
    const state = async () => (await of.list())[0].state;
    expect(await state()).toBe('closed');
    const held = openSync(lock(THEIRS), 'r');
    expect(await state()).toBe('working');
    appendFileSync(file(THEIRS), mark('task_complete'));
    expect(await state()).toBe('open');
    // A line that is still being written is read once it is whole.
    const start = mark('task_started');
    appendFileSync(file(THEIRS), start.slice(0, 20));
    expect(await state()).toBe('open');
    appendFileSync(file(THEIRS), start.slice(20));
    expect(await state()).toBe('working');
    const { written } = (await of.list())[0];
    expect([...await of.stillOpen({ ids: [THEIRS, MINE] })]).toEqual([[THEIRS, { state: 'working', written }]]);
    appendFileSync(file(THEIRS), mark('turn_aborted'));
    const aborted = (await of.stillOpen({ ids: [THEIRS] })).get(THEIRS)!;
    expect(aborted.state).toBe('open');
    expect(aborted.written).not.toBe(written);
    // A whole turn between two looks.
    appendFileSync(file(THEIRS), mark('task_started') + mark('task_complete'));
    const later = (await of.stillOpen({ ids: [THEIRS] })).get(THEIRS)!;
    expect(later.state).toBe('open');
    expect(later.written).not.toBe(aborted.written);
    expect((await of.stillOpen({ ids: [THEIRS] })).get(THEIRS)).toEqual(later);
    closeSync(held);
    expect(await state()).toBe('closed');
    expect((await of.stillOpen({ ids: [THEIRS] })).size).toBe(0);
  });

  it.runIf(process.platform === 'darwin')('have one that Orbital started while a terminal has it open', async () => {
    folders();
    writeFileSync(file(MINE), mark('task_complete'));
    writeFileSync(lock(MINE), '');
    const { of } = threads([thread(MINE, { originator: 'orbital' })]);
    expect(await of.list()).toEqual([]);
    const held = openSync(lock(MINE), 'r');
    expect(await of.list()).toMatchObject([{ providerSessionId: MINE, state: 'open' }]);
    closeSync(held);
  });

  it('are locked by the inodes of /proc/locks, however they are locked', () => {
    expect([...lockedInodes([
      '1: FLOCK  ADVISORY  WRITE 812 08:01:3145 0 EOF', '1: -> FLOCK  ADVISORY  WRITE 813 08:01:77 0 EOF',
      '2: OFDLCK ADVISORY  WRITE -1 00:2f:42 0 EOF', '3: POSIX  ADVISORY  READ 9 fd:00:12 128 128',
    ].join('\n'))]).toEqual([3145, 42, 12]);
  });

  it('are told of when they change, once for several writes and never for one Orbital runs', async () => {
    const { of } = threads([], (id) => id === MINE);
    const told: string[][] = [];
    // Of a Codex that never ran: the folders come with the first thread.
    const stop = of.watch(undefined, (ids) => { told.push(ids.sort()); });
    // The system takes a moment to begin watching.
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    folders();
    writeFileSync(file(THEIRS), mark('task_started'));
    writeFileSync(file(MINE), mark('task_started'));
    writeFileSync(lock(THEIRS), '');
    writeFileSync(join(home, 'thread-writer-locks', '.coordination.lock'), '');
    await vi.waitFor(() => { expect(told.length).toBeGreaterThan(0); }, 5_000);
    expect(new Set(told.flat())).toEqual(new Set([THEIRS]));
    stop();
  });
});
