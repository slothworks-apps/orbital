import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readTranscriptFile, type TranscriptEntry } from '../transcript/parser.js';
import { CHAIN_TYPES } from '../transcript/liveBranch.js';
import { StampedCache, fileStamp } from '../transcript/stampedCache.js';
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
 * How many subagent files' entries are kept: a working session is counted
 * again on every write, and nearly all of its subagents finished long ago.
 */
const SIDECHAIN_CACHE_FILES = 1000;
const sidechainCache = new StampedCache<TranscriptEntry[]>(SIDECHAIN_CACHE_FILES);

/** One subagent file as `forStats` keeps it, read again only once it changed. Throws when it cannot be read. */
function readSidechainFile(path: string): TranscriptEntry[] {
  return sidechainCache.get(path, fileStamp(path) ?? '', () => readTranscriptFile(path, forStats));
}

/**
 * What `computeStats` reads of a sidechain entry: when, whose, its usage and
 * its tool calls' names. Not what was said or what the tools returned, which
 * is nearly all of the file, and a session's subagents can add up to
 * gigabytes (fix `the-server-runs-out-of-memory-on-a-session-with-many-subagents`).
 * A field `computeStats` starts to read of a sidechain has to be added here.
 *
 * A line that is no part of a conversation keeps only its place: the CLI logs
 * every request it makes in the same file (`api-request-blob`), which can be
 * a third of it. One that is, yet is not marked as a sidechain, is counted as
 * the session's own and stays whole.
 */
export function forStats(entry: TranscriptEntry): TranscriptEntry {
  if (!CHAIN_TYPES.has(entry.type)) return { type: entry.type };
  if (entry.isSidechain !== true) return entry;
  const { type, agentId, timestamp, requestId, message } = entry;
  const usage = message?.usage;
  return {
    type, isSidechain: true, agentId, timestamp, requestId,
    ...(message ? {
      message: {
        role: message.role,
        model: message.model,
        content: Array.isArray(message.content)
          ? message.content.map((block) => ({ type: block?.type, id: block?.id, name: block?.name }))
          : [],
        ...(usage ? {
          usage: {
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            cache_read_input_tokens: usage.cache_read_input_tokens,
            cache_creation_input_tokens: usage.cache_creation_input_tokens,
            cache_creation: usage.cache_creation,
          },
        } : {}),
      },
    } : {}),
  };
}

/**
 * The sidechain entries the CLI wrote beside a session transcript, in
 * `<session-id>/subagents/agent-*.jsonl` — on the current CLI they are not in
 * the session file at all (`docs/domains/subagents-in-transcripts.md`), so a
 * stats pass that reads only the session file reports no subagent tokens
 * whatsoever. Missing or unreadable files yield nothing rather than throwing:
 * a session without subagents has no such directory, which is the common case.
 * They are cut to what stats read (`forStats`), and shared between calls.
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
      for (const entry of readSidechainFile(join(dir, file))) entries.push(entry);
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
  return readTranscriptFile(transcriptPath).concat(readSubagentEntries(transcriptPath));
}
