/**
 * Session notes (spec 2026-12-12-session-notes-design): information the
 * agent keeps at hand for the user, per session — a one-line title and a
 * markdown body. The agent writes them through four tools on Orbital's
 * `orbital` MCP server; the user reads, copies and deletes them. They live
 * in the Mac's database, not in the transcript, so a rewind keeps them.
 *
 * What the Mac, the desktop and the phone agree on: the Labs key, the
 * limits, the tools' names as the CLI writes them into a transcript, the
 * wire shape of a note, and the result line the transcript's rows read a
 * note's title back from.
 */

/** The Labs switch: off, no session gets the tools and the notes are hidden everywhere. */
export const SESSION_NOTES_ENABLED_KEY = 'session_notes_enabled';

/** The most characters of a note's title: one line. */
export const NOTE_TITLE_MAX = 120;
/** The most characters of a note's markdown body. */
export const NOTE_BODY_MAX = 8000;
/** The most notes one session holds; past it `notes_add` is refused. */
export const NOTES_PER_SESSION_MAX = 30;

/** The tools' own names on Orbital's MCP server. */
export const NOTES_ADD_TOOL_NAME = 'notes_add';
export const NOTES_UPDATE_TOOL_NAME = 'notes_update';
export const NOTES_REMOVE_TOOL_NAME = 'notes_remove';
export const NOTES_LIST_TOOL_NAME = 'notes_list';

/** The tools' names as the CLI writes them into a transcript. */
export const NOTES_ADD_TOOL = `mcp__orbital__${NOTES_ADD_TOOL_NAME}`;
export const NOTES_UPDATE_TOOL = `mcp__orbital__${NOTES_UPDATE_TOOL_NAME}`;
export const NOTES_REMOVE_TOOL = `mcp__orbital__${NOTES_REMOVE_TOOL_NAME}`;
export const NOTES_LIST_TOOL = `mcp__orbital__${NOTES_LIST_TOOL_NAME}`;
export const NOTES_TOOLS = [NOTES_ADD_TOOL, NOTES_UPDATE_TOOL, NOTES_REMOVE_TOOL, NOTES_LIST_TOOL] as const;

/** The event on `session:<id>` that tells open clients the session's notes changed: they read them again. */
export const NOTES_EVENT = 'notes';

/** One note, as `GET /api/sessions/:id/notes` carries it. */
export interface SessionNote {
  id: string;
  title: string;
  body: string;
  /** The user asked for it; false, the agent saved it on its own. */
  asked: boolean;
  /** Epoch ms. */
  createdAt: number;
  /** Epoch ms. */
  updatedAt: number;
  /**
   * Epoch ms of the user's deletion, null while the note stands. A deleted
   * note is restorable for ever: the route still lists it so a transcript
   * row can offer Undo, and the agent no longer sees it.
   */
  deletedAt: number | null;
}

/** What a change did to a note, as its tool's result says it. */
export type NoteChange = 'saved' | 'updated' | 'removed';

/**
 * The tool result of an accepted `notes_add`, `notes_update` or
 * `notes_remove`: one line the agent reads its note's id from, and the
 * transcript's row its title. `notes_remove` carries only an id, so the
 * title it shows can come from nowhere else.
 */
export function noteResultText(change: NoteChange, note: { id: string; title: string }): string {
  return `Note ${change} (id ${note.id}): ${note.title}`;
}

const RESULT_LINE = /^Note (saved|updated|removed) \(id ([A-Za-z0-9_-]+)\): (.+)$/;

/**
 * A result written by `noteResultText`, read back; null for anything else (a
 * refusal among them). Tolerant of what a later Mac may add: blank lines or
 * whitespace before it, anything after its first line, a CRLF.
 */
export function readNoteResult(text: string): { change: NoteChange; id: string; title: string } | null {
  const line = text.trimStart().split(/\r?\n/, 1)[0] ?? '';
  const match = RESULT_LINE.exec(line.trim());
  if (!match) return null;
  const title = match[3].trim();
  return title ? { change: match[1] as NoteChange, id: match[2], title } : null;
}

/** A note as the user copies it: the title as a heading, then the body, as markdown. */
export function noteAsMarkdown(note: Pick<SessionNote, 'title' | 'body'>): string {
  return `## ${note.title}\n\n${note.body}`;
}
