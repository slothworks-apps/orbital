import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseTranscript, type TranscriptEntry } from '../transcript/parser.js';

/** Where the CLI puts a session's sidechains, relative to the session file. */
const SUBAGENT_DIR = 'subagents';
const SUBAGENT_FILE = /^agent-.*\.jsonl$/;
const SUBAGENT_META_FILE = /^agent-(.+)\.meta\.json$/;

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
  const dir = join(dirname(transcriptPath), basename(transcriptPath, '.jsonl'), SUBAGENT_DIR);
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

/**
 * The meta files beside a session's sidechains, by agent id (the `<id>` of
 * `agent-<id>.meta.json`, the same value the sidechain entries carry in
 * `agentId`). They are how a sidechain's cost finds the `Agent` call that
 * dispatched it (`docs/domains/subagents-in-transcripts.md`). A missing
 * directory, an unreadable file or a field that is not a string reads as
 * nothing: an agent without its meta is billed outside messages, not guessed.
 */
export function readSubagentMetas(transcriptPath: string): Map<string, SubagentMeta> {
  const dir = join(dirname(transcriptPath), basename(transcriptPath, '.jsonl'), SUBAGENT_DIR);
  const out = new Map<string, SubagentMeta>();
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return out;
  }
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  for (const file of files) {
    const id = SUBAGENT_META_FILE.exec(file)?.[1];
    if (!id) continue;
    try {
      const raw: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      if (typeof raw !== 'object' || raw === null) continue;
      const m = raw as Record<string, unknown>;
      out.set(id, {
        toolUseId: str(m.toolUseId),
        parentAgentId: str(m.parentAgentId),
        description: str(m.description),
        agentType: str(m.agentType),
      });
    } catch {
      // One meta unreadable costs that agent its message, nothing more.
    }
  }
  return out;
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
