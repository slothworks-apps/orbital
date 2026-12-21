import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseTranscript, type TranscriptEntry } from '../transcript/parser.js';
import { subagentDirOf, subagentMetaFiles } from '../walkthrough/subagents.js';

const SUBAGENT_FILE = /^agent-.*\.jsonl$/;
/** What a subagent file's name carries in front of the agent's id. */
const AGENT_STEM_PREFIX = 'agent-';
/** Sessions whose metas are kept at once: the ones a stats page is open on. */
const META_CACHE_MAX = 8;

/** What `agent-<id>.meta.json` says about one subagent run, by the fields stats read. */
export interface SubagentMeta {
  /** The `Agent` tool_use that started it — a sidechain one for a nested agent. */
  toolUseId: string;
  /** The agent that dispatched it, for a nested one. */
  parentAgentId: string;
  description: string;
  agentType: string;
}

/**
 * The sidechain entries the CLI wrote beside a session transcript, in
 * `<session-id>/subagents/agent-*.jsonl` — on the current CLI they are not in
 * the session file at all (`docs/domains/subagents-in-transcripts.md`), so a
 * stats pass that reads only the session file reports no subagent tokens
 * whatsoever. Missing or unreadable files yield nothing rather than throwing:
 * a session without subagents has no such directory, which is the common case.
 */
export function readSubagentEntries(transcriptPath: string): TranscriptEntry[] {
  const dir = subagentDirOf(transcriptPath);
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => SUBAGENT_FILE.test(f)).sort();
  } catch {
    return [];
  }
  const entries: TranscriptEntry[] = [];
  for (const file of files) {
    try {
      // A loop rather than `push(...)`: spreading a large file's entries as
      // arguments overflows the call stack.
      for (const entry of parseTranscript(readFileSync(join(dir, file), 'utf8'))) entries.push(entry);
    } catch {
      // One agent's file being unreadable costs that agent's tokens, not the
      // whole session's stats.
    }
  }
  return entries;
}

/** Metas read last, by subagent directory, under the directory's mtime: the CLI writes one once, at launch. */
const metaCache = new Map<string, { stamp: number; metas: Map<string, SubagentMeta> }>();
/** Meta files already reported as unreadable, so a page that polls says it once. */
const reportedUnreadable = new Set<string>();

/**
 * The meta files beside a session's sidechains, by agent id (the `<id>` of
 * `agent-<id>.meta.json`, the same value the sidechain entries carry in
 * `agentId`). They are how a sidechain's cost finds the `Agent` call that
 * dispatched it (`docs/domains/subagents-in-transcripts.md`). A missing
 * directory or a field that is not a string reads as nothing: an agent
 * without its meta is billed outside messages, not guessed. A file that will
 * not read is named in the server's log once — a half-written one on a live
 * session is expected, one that never reads is how a changed format shows.
 *
 * Kept until the directory changes, so a page that re-reads a live session
 * does not open every agent's file again; a read that met an unreadable file
 * is not kept.
 */
export function readSubagentMetas(transcriptPath: string): Map<string, SubagentMeta> {
  const dir = subagentDirOf(transcriptPath);
  let stamp: number;
  try {
    stamp = statSync(dir).mtimeMs;
  } catch {
    return new Map();
  }
  const hit = metaCache.get(dir);
  if (hit && hit.stamp === stamp) return hit.metas;

  const metas = new Map<string, SubagentMeta>();
  let complete = true;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const files = subagentMetaFiles(transcriptPath, (path) => {
    complete = false;
    if (reportedUnreadable.has(path)) return;
    reportedUnreadable.add(path);
    console.warn(`stats: subagent meta unreadable, its cost is counted outside messages: ${path}`);
  });
  for (const { stem, fields } of files) {
    metas.set(stem.slice(AGENT_STEM_PREFIX.length), {
      toolUseId: str(fields.toolUseId),
      parentAgentId: str(fields.parentAgentId),
      description: str(fields.description),
      agentType: str(fields.agentType),
    });
  }
  metaCache.delete(dir);
  if (complete) {
    metaCache.set(dir, { stamp, metas });
    while (metaCache.size > META_CACHE_MAX) metaCache.delete(metaCache.keys().next().value as string);
  }
  return metas;
}

/**
 * Everything `computeStats` needs for one session: its own transcript first,
 * then its sidechains. `computeStats` keys on `isSidechain` rather than on
 * which file a line came from, so the concatenation needs no marking — but the
 * session's own entries stay in write order, which is what the turn and tool
 * pairing reads. Throws if the session transcript itself cannot be read.
 */
export function readSessionEntries(transcriptPath: string): TranscriptEntry[] {
  return parseTranscript(readFileSync(transcriptPath, 'utf8')).concat(readSubagentEntries(transcriptPath));
}
