import { toolActionOf } from '@orbital/shared/toolActions';
import { TASK_LAUNCHING_TOOLS } from '@orbital/shared/toolActions';
import type { LaunchingCall } from '../../transcript/backgroundTasks.js';

/**
 * How many `Bash`/`Monitor` calls a session remembers for the background
 * task tracker. The tracker reads a call when the `task_started` it causes
 * arrives, right behind it on the stream, so only the newest few ever
 * matter; the cap keeps a long session's foreground commands from piling up.
 */
const MAX_LAUNCHING_CALLS = 200;

/**
 * The CLI's answer to a background `Bash`: `Command running in background
 * with ID: <id>. Output is being written to: <path>.output. …`. The path is
 * taken from here and from `task_notification.output_file`, never built
 * (spec 2026-09-28-background-tasks-design § 4).
 */
const OUTPUT_PATH_IN_RESULT = /Output is being written to: (\/.*?\.output)(?=[.\s]|$)/;

/** The text of a `tool_result` block's content, string or text-block array alike. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
    .join('\n');
}

/** Which of one session's tool calls launched its background tasks and subagents. */
export class TaskCalls {
  /**
   * The session's `Bash` and `Monitor` calls by `tool_use` id, with the
   * output path their `tool_result` named once it arrived — what the
   * background task tracker reads to tell a monitor from a shell and to show
   * the command (spec 2026-09-28-background-tasks-design § 2). Oldest first,
   * capped at `MAX_LAUNCHING_CALLS`; dies with the session.
   */
  private launching = new Map<string, LaunchingCall>();
  /**
   * Each subagent's dispatching `Agent` call, by the agent id `canUseTool`
   * names it with (`agentID`) — `task_started` pairs the two, its `task_id`
   * being that agent id.
   */
  private agents = new Map<string, string>();
  /**
   * An `Agent` call made inside a subagent, and the `Agent` call that subagent
   * came from — what walks a nested agent's prompt up to the main-chain call
   * its time is counted in.
   */
  private parents = new Map<string, string>();

  constructor(private onOutputPath: (toolUseId: string, path: string) => void) {}

  /**
   * Keeps what the background task tracker needs from one frame: each
   * `Bash`/`Monitor` call, and the output path its `tool_result` names. The
   * assistant frame with the call precedes the `task_started` it causes; the
   * result usually follows it, so a path found here is also handed on.
   */
  noteLaunches(msg: any): void {
    const content = msg.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block?.type === 'tool_use' && TASK_LAUNCHING_TOOLS.has(block.name) && typeof block.id === 'string') {
        const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {};
        this.launching.set(block.id, { name: block.name, input });
        if (this.launching.size > MAX_LAUNCHING_CALLS) {
          this.launching.delete(this.launching.keys().next().value!);
        }
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const call = this.launching.get(block.tool_use_id);
        if (!call || call.outputPath) continue;
        const path = OUTPUT_PATH_IN_RESULT.exec(toolResultText(block.content))?.[1];
        if (!path) continue;
        call.outputPath = path;
        this.onOutputPath(block.tool_use_id, path);
      }
    }
  }

  launchingCall(toolUseId: string): LaunchingCall | undefined {
    return this.launching.get(toolUseId);
  }

  /** One task event: a `task_started` names the call its agent came from. */
  noteTask(msg: any): void {
    if (msg.subtype === 'task_started' && typeof msg.task_id === 'string' && typeof msg.tool_use_id === 'string') {
      this.agents.set(msg.task_id, msg.tool_use_id);
    }
  }

  /** The `Agent` calls in one frame of the subagent dispatched by `parent`. */
  noteNested(msg: any, parent: string): void {
    if (msg.type !== 'assistant') return;
    const content = msg.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block?.type === 'tool_use' && toolActionOf(block.name).kind === 'subagent' && typeof block.id === 'string') {
        this.parents.set(block.id, parent);
      }
    }
  }

  /**
   * The main-chain `Agent` call a subagent's prompt belongs to, or null when
   * the agent's `task_started` was never seen. A nested agent is walked up to
   * the outermost call: that is the only `Agent` run the main chain times.
   */
  dispatchingCall(agentId: string): string | null {
    let call = this.agents.get(agentId);
    if (call === undefined) return null;
    // Bounded by the map's size, so a cycle a malformed stream could build
    // cannot hang the settle.
    for (let hops = 0; hops < this.parents.size; hops++) {
      const parent = this.parents.get(call);
      if (parent === undefined) break;
      call = parent;
    }
    return call;
  }
}
