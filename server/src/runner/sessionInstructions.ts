/**
 * The appendix every session Orbital starts carries after the `claude_code`
 * preset (spec 2026-09-30-session-instructions-design). Two layers the user
 * switches from Settings › Sessions › INSTRUCTIONS — Orbital's tips and the
 * user's own text — plus the Narrate commentary switch from Experimental.
 * Pure: the runner gets a closure over the settings store that calls
 * `composeAppendix`, and nothing here reads a database.
 */

import { SHELL_INTENT_INSTRUCTION } from './shellIntentHook.js';
import { PROGRESS_LIST_INSTRUCTION } from '../progress/service.js';
import { SESSION_NOTES_INSTRUCTION } from '../notes/service.js';

export interface SessionTip {
  /** Stable once shipped: a later per-tip switch stores it (spec § 6). */
  id: string;
  /** Heads the tip in the Settings preview. */
  title: string;
  /** What the model reads. */
  text: string;
  /** About tools only Claude Code has; another agent is not told. */
  claudesOnly?: true;
  /** About the tool that asks the user: another agent is told the name of its own, or nothing when it has none. */
  aboutQuestions?: true;
}

/** Claude Code's tool that asks the user, as the tip names it. */
const QUESTION_TOOL = 'AskUserQuestion';

/**
 * Orbital's tips, shipped with the app rather than stored: they change
 * with the version and the user never edits them (spec § 2). The array's
 * order is the order they reach the session: the background tips first, so
 * they follow the rule about background shells. Each says "do X, because
 * Orbital does Y" and nothing more.
 */
export const SESSION_TIPS: readonly SessionTip[] = [
  {
    id: 'long-commands-in-background',
    claudesOnly: true,
    title: 'Long commands in the background',
    text:
      'Run test suites, builds, dev servers and watchers in the background. Orbital lists ' +
      'background tasks with their live output and lets the user stop each one; a foreground ' +
      'command shows nothing until it ends.',
  },
  {
    id: 'stop-background-tasks-when-done',
    claudesOnly: true,
    title: 'Stop background tasks when done',
    text:
      'When the work is finished, stop the background tasks you started. Orbital lists every ' +
      'running task under its session, so a forgotten server stays there long after the work is ' +
      'done. Leave one running only if the user asked for it.',
  },
  {
    id: 'ask-user-question',
    aboutQuestions: true,
    title: `Choices through ${QUESTION_TOOL}`,
    text:
      `Offer a choice between options through the ${QUESTION_TOOL} tool, not as a numbered list: ` +
      'Orbital shows the tool call as a card with buttons. Put whatever the user must read before ' +
      'answering in a text block of the same message; your thinking is not shown to them.',
  },
  {
    id: 'paths-in-code-spans',
    title: 'Clickable file paths',
    text:
      'Refer to a file as its path, optionally with `:line`, alone inside an inline code span. ' +
      'Orbital turns such a span into a link that opens the file; a path inside a sentence or a ' +
      'command is plain text.',
  },
];

/**
 * Opens every appendix: the preset tells the model its output is shown in
 * a terminal, and the tips and rules that follow name Orbital without
 * saying what it is.
 */
export const SESSION_CONTEXT =
  'This session runs in Orbital, an app that shows Claude Code sessions in a window instead of a ' +
  'terminal; the user reads your replies and answers your questions there.';

/** The same for a session of another agent. */
export const OTHER_SESSION_CONTEXT =
  'This session runs in Orbital, an app that shows coding agents\' sessions in a window instead of a ' +
  'terminal; the user reads your replies and answers your questions there.';

/**
 * What every session is told whatever the switches say: rules Orbital
 * enforces anyway, stated up front so that breaking one is the exception.
 * Not tips — the user cannot turn them off, and the Settings preview does
 * not list them. About Claude Code's own shells, so for its sessions only.
 */
export const SESSION_RULES: readonly string[] = [SHELL_INTENT_INSTRUCTION];

/**
 * Appended while Settings › Experimental › "Comment for Narrate" is on
 * (spec 2026-09-30-narrate-out-of-band-design § Settings › Experimental).
 * It asks for visible prose and nothing else, so the why of a change is in
 * the record the narrate query reads.
 */
export const NARRATE_COMMENTARY_PROMPT =
  'Before you change a file, say in a sentence or two what you are changing and why. ' +
  'If you considered another way and rejected it, name it and say why in the same place.';

/** Where a session in a linked worktree works, as its appendix tells it. */
export interface WorktreeContext {
  path: string;
  branch: string;
  /** `branch.<name>.gh-merge-base`, or null when it is not set. */
  prTarget: string | null;
  /** The branch carries the temporary name the launch falls back to. */
  temporary: boolean;
}

/**
 * What a session in a linked worktree is told, whoever made the worktree
 * (spec 2026-11-02-work-in-a-worktree-design § What the session is told).
 * It informs; it does not ask for a pull request.
 */
export function worktreeInstruction(tree: WorktreeContext): string {
  const parts = [`You run in the worktree \`${tree.path}\` on branch \`${tree.branch}\`.`];
  if (tree.prTarget) parts.push(`Its pull request targets \`${tree.prTarget}\`.`);
  if (tree.temporary) parts.push('This is a temporary name: rename the branch to fit the work (`git branch -m`) before your first commit.');
  return parts.join(' ');
}

export interface AppendixInput {
  /** Whether Claude reads it; absent, it does. */
  claudes?: boolean;
  /** The tool another agent asks the user with; absent, it has none. */
  questionTool?: string;
  /** `session_instructions_tips` */
  tipsOn: boolean;
  /**
   * Ids of tips to leave out. Reserved for the per-tip switch (spec § 6):
   * nothing passes it yet, and an id no tip carries is ignored.
   */
  tipsOff?: readonly string[];
  /** `narrate_commentary` */
  commentary: boolean;
  /** `session_instructions_custom` */
  customOn: boolean;
  /** `session_instructions_custom_text`, as stored — trimmed here, not on write. */
  customText: string;
  /** The linked worktree the session works in; absent outside one. */
  worktree?: WorktreeContext | null;
  /** The session writes a progress list (spec 2026-11-09-progress-list-design); absent, it does not. */
  progressList?: boolean;
  /** The session has the note tools (spec 2026-12-12-session-notes-design); absent, it does not. */
  sessionNotes?: boolean;
}

/**
 * The context line, Orbital's rules, where the session works when that is a
 * worktree, the progress list's sentence when it writes one, the notes' paragraph when it keeps them, then the tips, then the commentary, then the user's text,
 * a blank line between blocks; the user's text goes last so that where it
 * contradicts a tip it wins. The rules are on whatever the switches say:
 * Orbital enforces them either way, so they only spare the agent a refusal.
 * The return type keeps `null` for a bare preset, though the context line
 * means a block always survives.
 */
export function composeAppendix(input: AppendixInput): string | null {
  const claudes = input.claudes !== false;
  const blocks: string[] = claudes ? [SESSION_CONTEXT, ...SESSION_RULES] : [OTHER_SESSION_CONTEXT];
  if (input.worktree) blocks.push(worktreeInstruction(input.worktree));
  if (input.progressList) blocks.push(PROGRESS_LIST_INSTRUCTION);
  if (input.sessionNotes) blocks.push(SESSION_NOTES_INSTRUCTION);
  if (input.tipsOn) {
    const off = new Set(input.tipsOff ?? []);
    for (const tip of SESSION_TIPS) {
      if (off.has(tip.id)) continue;
      if (claudes) blocks.push(tip.text);
      else if (tip.aboutQuestions) {
        if (input.questionTool) blocks.push(tip.text.replaceAll(QUESTION_TOOL, input.questionTool));
      } else if (!tip.claudesOnly) blocks.push(tip.text);
    }
  }
  if (input.commentary) blocks.push(NARRATE_COMMENTARY_PROMPT);
  if (input.customOn) {
    const text = input.customText.trim();
    if (text) blocks.push(text);
  }
  return blocks.length ? blocks.join('\n\n') : null;
}
