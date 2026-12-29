import {
  linePathOf, sentMessageOf, shellCommandOf, toolActionOf, type ToolAction, type ToolActionKind,
} from '@orbital/shared/toolActions';

/**
 * Tracks the most recent tool calls per session, for display on cards and
 * ships. Kept in memory only — dropped when a session ends — and fed from
 * wherever tool_use blocks pass: the Runner's stream and transcript tails.
 */

export interface RecentTool {
  name: string;
  /**
   * What kind of call it was. The kind alone, not the whole action: the
   * summary says the rest, and the list rides on every session snapshot.
   */
  kind: ToolActionKind;
  summary: string | null;
  at: number;
}

/** Maximum number of recent tool calls kept per session. */
const MAX_RECENT_TOOLS = 30;

/**
 * The one line that says what a call was about: its file, the start of its
 * command, what it looks for. File contents, edit strings, and command output
 * are never included. Null for a call with nothing of the kind to show, a
 * tool this build does not know included.
 */
function summaryOf(action: ToolAction, toolInput: unknown): string | null {
  const line = lineOf(action, toolInput);
  return line === undefined ? null : truncate(line);
}

function lineOf(action: ToolAction, toolInput: unknown): string | undefined {
  switch (action.kind) {
    case 'edit':
    case 'read':
      return linePathOf(action);
    case 'shell':
      return shellCommandOf(toolInput)?.split('\n')[0];
    case 'search':
      return action.pattern;
    case 'web':
      return action.target;
    case 'subagent':
      return action.description ?? action.agentType;
    case 'mcp':
      // Its arguments are its own, so the first one that is a text stands for the call.
      return typeof toolInput === 'object' && toolInput !== null
        ? Object.values(toolInput).find((value) => typeof value === 'string')
        : undefined;
    case 'sessionMessage':
      return sentMessageOf(action, toolInput)?.split('\n')[0];
    case 'other':
      return action.label;
    default:
      return undefined;
  }
}

/** Truncate to 80 chars and collapse whitespace. */
function truncate(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > 80 ? collapsed.slice(0, 77) + '…' : collapsed;
}

/**
 * Per-session store of recent tool calls. The Runner feeds it from
 * tool_use blocks in messages, and the transcript tail feeds it from
 * the transcript path. Dropped when a session ends.
 */
export class RecentToolsStore {
  private tools = new Map<string, RecentTool[]>();

  /**
   * Record a tool call. Returns true if this call was added (always true
   * unless `toolName` extraction fails entirely). `action` is the driver's
   * reading of the call; a transcript's raw block comes without one.
   */
  record(
    sessionId: string, toolName: string, toolInput: unknown, at: number,
    action: ToolAction = toolActionOf(toolName, toolInput),
  ): boolean {
    const summary = summaryOf(action, toolInput);
    // Still record even if summary is null — the tool was called
    const tool: RecentTool = { name: toolName, kind: action.kind, summary, at };

    let calls = this.tools.get(sessionId);
    if (!calls) {
      calls = [];
      this.tools.set(sessionId, calls);
    }

    calls.push(tool);
    // Keep only the most recent MAX_RECENT_TOOLS
    if (calls.length > MAX_RECENT_TOOLS) {
      calls.splice(0, calls.length - MAX_RECENT_TOOLS);
    }
    return true;
  }

  /** Get all recent tools for a session. */
  all(sessionId: string): RecentTool[] {
    return [...(this.tools.get(sessionId) ?? [])];
  }

  /** Forget a session entirely — it ended. */
  drop(sessionId: string): void {
    this.tools.delete(sessionId);
  }
}
