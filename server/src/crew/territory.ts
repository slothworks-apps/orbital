/**
 * Territories (adr crew-members-share-a-worktree-by-territory): the paths an
 * assignment may write to in a worktree several members share. Patterns are
 * relative to the worktree's root. One without a wildcard covers the path and
 * everything beneath it.
 */

import { tmpdir } from 'node:os';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { canonicalPath } from '../harness/project.js';

/** A pattern as it is kept: relative, `/` between segments, no `./` and no slash at the end. Null for one that leaves the worktree. */
export function normalPattern(raw: string): string | null {
  const trimmed = raw.trim().replaceAll('\\', '/');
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

const startsWith = (path: readonly string[], start: readonly string[]): boolean =>
  start.every((segment, i) => path[i] === segment);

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
  return inner.find((pattern) => !outer.some((o) => o === pattern || (!WILD.test(o) && startsWith(fixedPart(pattern), fixedPart(o))))) ?? null;
}

/** A pattern as an expression over a relative path. `*` stays in a segment, `**` does not. */
function expressionOf(pattern: string): RegExp {
  if (pattern === '.') return /^/;
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      // `**/` also stands for no directory at all.
      if (pattern[i + 2] === '/') { out += '(?:.*/)?'; i += 2; } else { out += '.*'; i += 1; }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '{') {
      const end = pattern.indexOf('}', i);
      if (end === -1) { out += '\\{'; continue; }
      out += `(?:${pattern.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\{}*?]/g, '\\$&')).join('|')})`;
      i = end;
    } else out += c.replace(/[.+^$()|[\]\\}]/g, '\\$&');
  }
  return new RegExp(`^${out}(?:/|$)`);
}

/** Whether a path relative to the root, `/` between segments, is in the territory. */
export function covers(territory: readonly string[], path: string): boolean {
  return territory.some((pattern) => expressionOf(pattern).test(path));
}

const under = (path: string, dir: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);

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
