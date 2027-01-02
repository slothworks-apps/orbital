/**
 * Territories (adr crew-members-share-a-worktree-by-territory): the paths an
 * assignment may write to in a worktree several members share. Patterns are
 * relative to the worktree's root. One without a wildcard covers the path and
 * everything beneath it.
 */

import { tmpdir } from 'node:os';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { isWithin } from '../files/preview.js';
import { canonicalPath } from '../harness/project.js';

/** The longest pattern, and the most a brace may make of one: nobody names a folder with more. */
const PATTERN_MAX = 300;
const ALTERNATIVES_MAX = 50;

/** A pattern as it is kept: relative, `/` between segments, no `./` and no slash at the end. Null for one that leaves the worktree, or is no sensible path. */
export function normalPattern(raw: string): string | null {
  const trimmed = raw.trim().replaceAll('\\', '/');
  if (trimmed.length > PATTERN_MAX || (trimmed.match(/,/g)?.length ?? 0) >= ALTERNATIVES_MAX || (trimmed.match(/\{/g)?.length ?? 0) > 2) return null;
  if (trimmed === '' || isAbsolute(trimmed) || trimmed.startsWith('~')) return null;
  const path = posix.normalize(trimmed).replace(/\/+$/, '');
  if (path === '..' || path.startsWith('../')) return null;
  return path === '' ? '.' : path;
}

/** The patterns normalized, or the first that is not one. */
export function normalTerritory(raw: readonly string[]): { ok: true; territory: string[] } | { ok: false; pattern: string } {
  const territory: string[] = [];
  for (const pattern of raw) {
    const normal = normalPattern(pattern);
    if (normal === null) return { ok: false, pattern };
    if (!territory.includes(normal)) territory.push(normal);
  }
  return { ok: true, territory };
}

/** `[` is not one: folders named `[id]` are common. */
const WILD = /[*?{]/;

/** The segments before the first wildcard: what the pattern surely lies under. */
function fixedPart(pattern: string): string[] {
  if (pattern === '.') return [];
  const segments = pattern.split('/');
  const wild = segments.findIndex((s) => WILD.test(s));
  return wild === -1 ? segments : segments.slice(0, wild);
}

/** Compared without case: on most disks `Docs` and `docs` are one folder, and where they are two, one owner of both does no harm. */
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const startsWith = (path: readonly string[], start: readonly string[]): boolean =>
  start.every((segment, i) => path[i] !== undefined && same(path[i], segment));

/**
 * Whether two patterns may cover the same file. Judged by what is before the
 * wildcards, so it can say yes for two that never meet, and never no for two
 * that do.
 */
function mayMeet(a: string, b: string): boolean {
  const [x, y] = [fixedPart(a), fixedPart(b)];
  return startsWith(x, y) || startsWith(y, x);
}

/** The first pair of patterns that may cover the same file, or null. */
export function overlapOf(a: readonly string[], b: readonly string[]): [string, string] | null {
  for (const one of a) for (const other of b) if (mayMeet(one, other)) return [one, other];
  return null;
}

/** The first of `inner` that is not surely inside `outer`, or null when all are. */
export function outsideOf(inner: readonly string[], outer: readonly string[]): string | null {
  return inner.find((pattern) => !outer.some((o) => same(o, pattern) || (!WILD.test(o) && startsWith(fixedPart(pattern), fixedPart(o))))) ?? null;
}

/** `src/{a,b}` as `src/a` and `src/b`. A brace that is not closed stays as it is. */
function alternatives(pattern: string): string[] {
  const found = /\{([^{}]*)\}/.exec(pattern);
  if (!found) return [pattern];
  const [before, after] = [pattern.slice(0, found.index), pattern.slice(found.index + found[0].length)];
  return found[1].split(',').flatMap((one) => alternatives(before + one + after));
}

/**
 * One segment against one with `*` and `?`. By hand and not as an expression:
 * the pattern is an agent's, and one with many wildcards would backtrack for
 * minutes on the thread everything else runs on.
 */
function segmentMatches(segment: string, pattern: string): boolean {
  let [s, p, star, from] = [0, 0, -1, 0];
  while (s < segment.length) {
    if (pattern[p] === '*') [star, p, from] = [p, p + 1, s];
    else if (p < pattern.length && (pattern[p] === '?' || same(pattern[p], segment[s]))) [s, p] = [s + 1, p + 1];
    else if (star !== -1) [p, from, s] = [star + 1, from + 1, from + 1];
    else return false;
  }
  return pattern.slice(p).replaceAll('*', '') === '';
}

/** Whether the pattern covers the path or a directory above it. `**` stands for any number of segments, none too. */
function coversPath(pattern: string, path: readonly string[]): boolean {
  if (pattern === '.') return true;
  /** How many segments of the path what was read of the pattern may have taken. */
  let ends = new Set([0]);
  for (const part of pattern.split('/')) {
    const next = new Set<number>();
    if (part === '**') for (let i = Math.min(...ends); i <= path.length; i++) next.add(i);
    else for (const i of ends) if (i < path.length && segmentMatches(path[i], part)) next.add(i + 1);
    if (next.size === 0) return false;
    ends = next;
  }
  return true;
}

/** Whether a path relative to the root, `/` between segments, is in the territory. */
export function covers(territory: readonly string[], path: string): boolean {
  const segments = path.split('/');
  return territory.some((pattern) => alternatives(pattern).some((one) => coversPath(one, segments)));
}

const under = (path: string, dir: string): boolean => path === dir || isWithin(path, dir);

/** Where scratch files go: nobody's work is there to be overwritten. */
function isTemporary(path: string): boolean {
  return [canonicalPath(tmpdir()), canonicalPath('/tmp')].some((dir) => under(path, dir));
}

/**
 * Whether a write to `file` is inside. Symlinks are followed as far as the
 * path exists, so a link in the territory does not lead out of it.
 * `territory` null: anywhere in the tree.
 */
export function mayWrite(file: string, cwd: string, root: string, territory: readonly string[] | null): boolean {
  const path = canonicalPath(resolve(cwd, file));
  const base = canonicalPath(root);
  if (!under(path, base)) return isTemporary(path);
  const inside = relative(base, path).split(sep).join('/');
  return inside !== '.git' && !inside.startsWith('.git/') && (territory === null || covers(territory, inside));
}

/**
 * A territory as whole files and folders, absolute, for a sandbox that knows
 * no wildcards but the `/**` of everything beneath a folder. Or the first
 * pattern that is not one, is git's own or goes through a link: a member could
 * have made that, and would be let in wherever it leads.
 */
export function fenceOf(root: string, territory: readonly string[]): { ok: true; paths: string[] } | { ok: false; pattern: string } {
  const base = canonicalPath(root);
  const paths: string[] = [];
  for (const pattern of territory) {
    const plain = pattern === '**' ? '.' : pattern.replace(/\/\*\*$/, '');
    const path = resolve(base, plain);
    // `[` has no meaning in a territory, and the sandbox would read one into it.
    if (/[*?{[\]]/.test(plain) || !same(canonicalPath(path), path) || !under(path, base) || under(path.toLowerCase(), resolve(base, '.git').toLowerCase())) return { ok: false, pattern };
    paths.push(path);
  }
  return { ok: true, paths };
}
