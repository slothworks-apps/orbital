import { fileEditOf, type EditAction, type Replacement, type ToolAction } from '@orbital/shared/toolActions';

/**
 * What an edit tool is about to do to a file, and how to say the same thing
 * back in that tool's own vocabulary (spec 2026-09-23-ide-bridge-design
 * § Talking back to the editor).
 *
 * `openDiff` shows a human two versions of a file and hands back the one they
 * settled on. Neither half of that is something the SDK gives us: the
 * `canUseTool` callback carries the tool's INPUT — a patch, for `Edit` — not
 * the file it would produce, and an approval may only travel back as an
 * input, never as bytes Orbital writes itself.
 *
 * So both directions are arithmetic over the tool's input, and all of it is
 * pure: the file is read by the caller and handed in.
 */

/**
 * Whether the ask is one the editor could review as a diff: an edit whose
 * input both *determines* the resulting file and can be rewritten to produce
 * any other file, which is exactly the pair of properties the round trip
 * needs. A notebook's has neither, and the agent that sends a ready diff
 * takes no other input back.
 */
export function isDiffable(action: ToolAction): action is EditAction {
  return action.kind === 'edit' && ['replace', 'multi', 'write'].includes(action.change);
}

/** The absolute path a diffable edit names, or null when it names none. */
export function editTargetPath(action: ToolAction): string | null {
  return (isDiffable(action) && action.path) || null;
}

/**
 * Applies one replacement the way the CLI's `Edit` does, or null when it
 * would not apply: a string that is not there, or an ambiguous one that
 * `replace_all` was not asked for. Returning null rather than guessing is
 * what keeps the diff from showing a change the tool will not make.
 */
function applyOp(content: string, op: Replacement): string | null {
  const first = content.indexOf(op.before);
  if (first === -1) return null;
  if (op.replaceAll) return content.split(op.before).join(op.after);
  if (content.indexOf(op.before, first + op.before.length) !== -1) return null;
  return content.slice(0, first) + op.after + content.slice(first + op.before.length);
}

/**
 * The file as this tool would leave it, or null when that cannot be worked
 * out — an unreadable input, or a patch that does not apply to what is on
 * disk. Null means "no diff to show", never "show an empty one".
 *
 * `original` is null for a file that is not there yet, which only `Write`
 * can be asked about.
 */
export function proposedContents(
  action: ToolAction,
  input: Record<string, unknown>,
  original: string | null,
): string | null {
  const edit = fileEditOf(action, input);
  if (edit?.change === 'write') return edit.content;
  if (original === null) return null;
  if (edit?.change === 'replace') return applyOp(original, edit);
  if (edit?.change === 'multi') {
    let content = original;
    for (const op of edit.edits) {
      const next = applyOp(content, op);
      if (next === null) return null;
      content = next;
    }
    return content;
  }
  return null;
}

/**
 * The tool's input rewritten so that running it produces exactly `saved` —
 * the file as the human left the diff tab, which need not be what Orbital
 * proposed.
 *
 * This is the whole reason a hand-edit in the editor is not silently
 * discarded. The agent's own tool still does the writing, so the edit lands
 * in the transcript as the tool call it was, rather than as bytes that
 * appeared from nowhere.
 *
 * The patch tools are rewritten to a single whole-file replacement:
 * `old_string` is the entire original, which occurs exactly once in it, so
 * the replacement is unambiguous by construction. Null when there is nothing
 * to key the replacement on — an empty original for a patch tool.
 *
 * Safe under either answer to the one thing about `openDiff` that is not
 * measured, namely whether the extension writes the file itself on save: if
 * it did, the rewritten `old_string` no longer matches and the tool errors
 * with the file already correct; if it did not, the tool writes `saved`.
 * Neither branch produces a file that is wrong.
 */
export function inputForSavedContents(
  action: ToolAction,
  input: Record<string, unknown>,
  original: string | null,
  saved: string,
): Record<string, unknown> | null {
  if (!isDiffable(action)) return null;
  if (action.change === 'write') return { ...input, content: saved };
  if (original === null || original === '') return null;
  const filePath = editTargetPath(action);
  if (filePath === null) return null;
  // The answer goes back to the tool that asked, so it is in Claude's own fields.
  if (action.change === 'replace') {
    return { file_path: filePath, old_string: original, new_string: saved, replace_all: false };
  }
  return { file_path: filePath, edits: [{ old_string: original, new_string: saved }] };
}
