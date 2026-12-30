/**
 * Every image and PDF of a session, from its parsed transcript (spec
 * 2026-10-09-session-media-design § What counts as media, § Data). Nothing
 * is persisted: the list is derived from the messages the transcript route
 * already caches, plus one `stat` per file a reply named.
 */
import { statSync } from 'node:fs';
import type { MediaItem } from '@orbital/shared/media';
import { resolve } from 'node:path';
import { actionOf, takesScreenshot } from '@orbital/shared/toolActions';
import { isImagePath, isPdfPath, mediaPathsInReply, scanPaths, writtenImagePaths } from '@orbital/shared/paths';
import { expandHome } from '../paths.js';
import type { ChatMessage, ImageRefEntry } from '../types.js';
import { readInSandboxes, resolveForSession, type NamedCheck } from '../files/preview.js';

export type { MediaItem };

/**
 * Where a path a reply named is now: on disk (with its `mtime`), nowhere, or
 * somewhere the session may not show — which leaves the item out.
 */
export type MediaLocation = { kind: 'ok'; mtimeMs: number } | { kind: 'not_found' } | { kind: 'outside' };

export type LocateMedia = (path: string, cwd: string | undefined) => MediaLocation;

/**
 * Locates a named path within the bounds the file routes read in: the
 * sandboxes `fileSandboxes` gives for the message's `cwd`, each widened by
 * `named` as `resolveForSession` does. One `stat`, no read.
 *
 * One of these serves one request: a `cwd`'s sandboxes are asked for once and
 * kept, since finding them opens every transcript file of the session, and a
 * session names over a thousand paths from a handful of directories (fix
 * opening-a-session-with-many-subagents-stalls-the-server).
 */
export function locateOnDisk(sandboxes: (cwd: string | undefined) => string[], named: NamedCheck): LocateMedia {
  const known = new Map<string | undefined, string[]>();
  const sandboxesFor = (cwd: string | undefined): string[] => {
    let dirs = known.get(cwd);
    if (!dirs) known.set(cwd, (dirs = sandboxes(cwd)));
    return dirs;
  };
  return (path, cwd) =>
    readInSandboxes<MediaLocation>(sandboxesFor(cwd), (dir) => {
      const confined = resolveForSession(dir, path, named);
      if (confined.kind !== 'ok') return confined;
      try {
        const stat = statSync(confined.path);
        return stat.isDirectory() ? { kind: 'not_found' } : { kind: 'ok', mtimeMs: stat.mtimeMs };
      } catch {
        return { kind: 'not_found' };
      }
    });
}

function refItem(
  m: ChatMessage, index: number, image: ImageRefEntry, source: 'you' | 'tool', tool?: string,
): MediaItem {
  return {
    id: `${m.id}:${index}`,
    kind: 'image',
    source,
    messageId: m.id,
    ts: m.timestamp ?? '',
    ref: image.ref,
    ...(image.w && image.h ? { w: image.w, h: image.h } : {}),
    ...(source === 'tool' && m.toolUseId ? { toolRun: m.toolUseId } : {}),
    ...(tool ? { tool } : {}),
  };
}

/** Whether the file changed after the reply named it, by its `mtime` against the reply's timestamp. */
function diskState(location: Extract<MediaLocation, { kind: 'ok' }>, ts: string): 'present' | 'changed' {
  const named = Date.parse(ts);
  return !Number.isNaN(named) && location.mtimeMs > named ? 'changed' : 'present';
}

/** Where a written or named path points, for comparing two spellings of one file. */
function pathKey(path: string, cwd: string | undefined): string {
  return resolve(cwd ?? '/', expandHome(path));
}

/**
 * The session's media before any file is looked at, oldest first, from its
 * transcript messages:
 *
 * - `you`: the images of a user row — attached in Orbital or pasted in the CLI.
 * - `tool`: the images of a tool_result, grouped by the tool_use id they answer.
 * - `agent`: the images and PDFs an assistant reply's text names
 *   (`mediaPathsInReply`).
 * - `written`: the images a tool call's input writes (`writtenImagePaths`),
 *   and those a screenshot tool's result text names — spec
 *   2026-10-13-session-media-more-design § Written images. One the call's own
 *   result already carried as an image is that `tool` item. A file named or
 *   written more than once is folded later, across the whole session
 *   (`withoutRepeatedFiles`).
 *
 * An assistant row carrying an image block has no source in the spec and is
 * left out. `agent` and `written` items carry no `disk` yet: `locateMedia`
 * decides it, and whether they stay.
 */
export function mediaCandidates(messages: readonly ChatMessage[]): MediaItem[] {
  const out: MediaItem[] = [];
  // A tool_result names only the call it answers; the call, earlier in the
  // transcript, carries the tool's name and what it does.
  const calls = new Map<string, ChatMessage>();
  // Each written item's call, and the calls whose result carried an image.
  const written = new Map<MediaItem, string | undefined>();
  const imaged = new Set<string>();
  const writtenItem = (m: ChatMessage, i: number, path: string, tool: string | undefined, call: string | undefined) => {
    const item: MediaItem = {
      id: `${m.id}:${i}`,
      kind: 'image',
      source: 'written',
      messageId: m.id,
      ts: m.timestamp ?? '',
      path,
      ...(m.cwd ? { cwd: m.cwd } : {}),
      ...(tool ? { tool } : {}),
    };
    written.set(item, call);
    out.push(item);
  };
  for (const m of messages) {
    if (m.role === 'tool_use' && m.toolUseId && m.toolName) calls.set(m.toolUseId, m);
    if (m.role === 'user') {
      m.images?.forEach((image, i) => out.push(refItem(m, i, image, 'you')));
    } else if (m.role === 'tool_result') {
      const call = m.toolUseId ? calls.get(m.toolUseId) : undefined;
      const tool = call?.toolName;
      if (m.images?.length) {
        if (m.toolUseId) imaged.add(m.toolUseId);
        m.images.forEach((image, i) => out.push(refItem(m, i, image, 'tool', tool)));
      } else if (call && takesScreenshot(actionOf(call)) && m.text) {
        // Saved to a file and said so, with no image in the answer.
        scanPaths(m.text, isImagePath).forEach((match, i) => writtenItem(m, i, match.path, tool, m.toolUseId));
      }
    } else if (m.role === 'tool_use' && m.toolName) {
      writtenImagePaths(actionOf(m), m.toolInput).forEach((path, i) => writtenItem(m, i, path, m.toolName, m.toolUseId));
    } else if (m.role === 'assistant' && m.text) {
      const ts = m.timestamp ?? '';
      mediaPathsInReply(m.text).forEach((path, i) => {
        out.push({
          id: `${m.id}:${i}`,
          kind: isPdfPath(path) ? 'pdf' : 'image',
          source: 'agent',
          messageId: m.id,
          ts,
          path,
          ...(m.cwd ? { cwd: m.cwd } : {}),
        });
      });
    }
  }
  if (imaged.size === 0) return out;
  return out.filter((item) => {
    const call = written.get(item);
    return call === undefined || !imaged.has(call);
  });
}

/**
 * One tile per file (spec 2026-10-13-session-media-more-design § Written
 * images): a written image gives way to any reply naming the same file —
 * the parent's or a subagent's — and a file written again is the first
 * write's item. Every item shows the file as it is now, so a second tile
 * would show the same picture. Paths are compared resolved against the cwd
 * each was written in. Run over the whole session, after the subagents'
 * lists are merged in, so neither turns nor transcripts split one file in two.
 */
export function withoutRepeatedFiles(items: readonly MediaItem[]): MediaItem[] {
  const named = new Set<string>();
  for (const item of items) if (item.source === 'agent' && item.path) named.add(pathKey(item.path, item.cwd));
  const seen = new Set<string>();
  return items.filter((item) => {
    if (item.source !== 'written' || !item.path) return true;
    const key = pathKey(item.path, item.cwd);
    if (named.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * One candidate with its file looked at, or null when it is left out: an
 * `agent` item gets its `disk`, and goes where the session may not show it;
 * a `written` item stays only while its file is there to show.
 */
export function locateItem(item: MediaItem, locate: LocateMedia): MediaItem | null {
  if (item.source !== 'agent' && item.source !== 'written') return item;
  const location = locate(item.path ?? '', item.cwd);
  if (location.kind === 'outside') return null;
  if (item.source === 'written') return location.kind === 'ok' ? item : null;
  return { ...item, disk: location.kind === 'not_found' ? 'missing' : diskState(location, item.ts) };
}

/** The media of one transcript's messages, oldest first: `mediaCandidates`, located, one tile per file. */
export function mediaItems(messages: readonly ChatMessage[], locate: LocateMedia): MediaItem[] {
  return withoutRepeatedFiles(mediaCandidates(messages).flatMap((item) => locateItem(item, locate) ?? []));
}
