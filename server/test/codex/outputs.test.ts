import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OutputFollower, readExitCode, readOutputTail } from '../../src/files/taskOutput.js';
import { OutputFiles } from '../../src/providers/codex/outputs.js';

let dir: string;
let root: string;
let victim: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'orbital-outputs-')));
  root = join(dir, 'codex-output');
  victim = join(dir, 'zshrc');
  writeFileSync(victim, 'mine\n[exited with code 0]\n');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

it('never writes where a swapped file points', () => {
  const file = new OutputFiles(root).create('s');
  file.append('one\n');
  const moved = join(dir, 'moved');
  renameSync(file.path, moved);
  symlinkSync(victim, file.path);
  file.append('two\n');
  expect(readFileSync(moved, 'utf8')).toBe('one\ntwo\n');
  file.rewrite('all\n');
  file.append('and more\n');
  expect(readFileSync(moved, 'utf8')).toBe('all\nand more\n');
  file.close();
  file.append('late');
  expect(readFileSync(victim, 'utf8')).toBe('mine\n[exited with code 0]\n');
});

it('makes nothing in a directory that is a link', () => {
  const files = new OutputFiles(root);
  const elsewhere = join(dir, 'elsewhere');
  mkdirSync(elsewhere);
  mkdirSync(root);
  symlinkSync(elsewhere, join(root, 's'));
  expect(() => files.create('s')).toThrow();
  expect(() => files.create('../s')).toThrow();
});

it('is the user’s alone, and goes with its session and with the next start', () => {
  const files = new OutputFiles(root);
  const [a, b] = [files.create('a'), files.create('b')];
  expect(statSync(root).mode & 0o777).toBe(0o700);
  expect(statSync(a.path).mode & 0o777).toBe(0o600);
  files.forget(['a']);
  expect([existsSync(a.path), existsSync(b.path)]).toEqual([false, true]);
  new OutputFiles(root);
  expect(existsSync(b.path)).toBe(false);
  a.close();
  b.close();
});

it('is not read through a link either', () => {
  const link = join(dir, 'task.output');
  symlinkSync(victim, link);
  expect(readOutputTail(link)).toBeNull();
  expect(readExitCode(link)).toBeUndefined();
  let gone = 0;
  const said: string[] = [];
  const follower = new OutputFollower(link, (_offset, text) => said.push(text), () => { gone += 1; });
  follower.start();
  rmSync(link);
  linkSync(victim, link);
  const later = new OutputFollower(link, (_offset, text) => said.push(text), () => { gone += 1; });
  later.start();
  rmSync(link);
  symlinkSync(victim, link);
  later.tick();
  expect([gone, said]).toEqual([2, []]);
});
