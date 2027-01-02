import { tool, type HookCallbackMatcher, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { ORBITAL_MCP_SERVER } from '../../runner/spawnTool.js';
import type { OrbitalTool, SessionTools } from '../tools.js';

/** Orbital's tools as the SDK takes them: the definitions, and the options that go with them. */
export interface ClaudeSessionTools {
  tools: SdkMcpToolDefinition<any>[];
  instructions?: string;
  /** The tools among them that need no permission card, as the CLI names them. */
  allowedTools: string[];
  /** Tools of the CLI's own taken away. */
  disallowedTools?: string[];
  /** The `PreToolUse` hooks that ask a tool's `beforeCall`. */
  preToolUse?: HookCallbackMatcher[];
}

/** The key the CLI puts a tool call's tool_use id under in the MCP request's `_meta`. */
const TOOL_USE_ID_META = 'claudecode/toolUseId';

/** What the CLI calls a tool of the session's `orbital` server. */
const cliName = (name: string): string => `mcp__${ORBITAL_MCP_SERVER}__${name}`;

function sdkTool({ name, description, inputSchema, handler, alwaysLoad }: OrbitalTool): SdkMcpToolDefinition<any> {
  return tool(name, description, inputSchema, (args, extra) => {
    const { signal, _meta } = (extra ?? {}) as { signal?: AbortSignal; _meta?: Record<string, unknown> };
    const id = _meta?.[TOOL_USE_ID_META];
    return handler(args, { ...(typeof id === 'string' && id !== '' ? { id } : {}), ...(signal ? { signal } : {}) });
  }, alwaysLoad ? { alwaysLoad } : undefined);
}

/** One hook per `beforeCall`, matching every tool that has it. */
function announceHooks(tools: OrbitalTool[]): HookCallbackMatcher[] {
  const groups = new Map<NonNullable<OrbitalTool['beforeCall']>, string[]>();
  for (const { name, beforeCall } of tools) {
    if (beforeCall) groups.set(beforeCall, [...(groups.get(beforeCall) ?? []), cliName(name)]);
  }
  return [...groups].map(([beforeCall, names]) => ({
    matcher: names.join('|'),
    hooks: [(input) => {
      if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({});
      const refusal = beforeCall({ id: input.tool_use_id, input: input.tool_input, subagent: Boolean(input.agent_id) });
      return Promise.resolve(refusal === null ? {} : {
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal },
      });
    }],
  }));
}

/** The CLI's tools that wait for the user's word: a question, and a plan to approve. */
const ASKING_TOOLS = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'];

/** Asks `guardEdit` before the CLI's own editing tools run. */
function editHook(guardEdit: (path: string) => string | null): HookCallbackMatcher {
  return {
    matcher: 'Edit|MultiEdit|Write|NotebookEdit',
    hooks: [(input) => {
      if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({});
      const { file_path: file, notebook_path: notebook } = (input.tool_input ?? {}) as { file_path?: unknown; notebook_path?: unknown };
      const path = typeof file === 'string' ? file : typeof notebook === 'string' ? notebook : null;
      const refusal = path === null ? null : guardEdit(path);
      return Promise.resolve(refusal === null ? {} : {
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal },
      });
    }],
  };
}

/** Asks `guardCall` before any tool runs: without a matcher, the hook is for all of them. */
function callHook(guardCall: NonNullable<SessionTools['guardCall']>): HookCallbackMatcher {
  return {
    hooks: [(input) => {
      if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({});
      const refusal = guardCall(input.tool_name, input.tool_input);
      return Promise.resolve(refusal === null ? {} : {
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal },
      });
    }],
  };
}

export function claudeSessionTools(given: SessionTools): ClaudeSessionTools {
  const { tools, instructions, guardEdit, guardCall } = given;
  const disallowedTools = [...(given.disallowedTools ?? []), ...(given.asksNobody ? ASKING_TOOLS : [])];
  const preToolUse = [...announceHooks(tools), ...(guardEdit ? [editHook(guardEdit)] : []), ...(guardCall ? [callHook(guardCall)] : [])];
  return {
    tools: tools.map(sdkTool),
    allowedTools: tools.filter((t) => !t.asks).map((t) => cliName(t.name)),
    ...(instructions ? { instructions } : {}),
    ...(disallowedTools.length > 0 ? { disallowedTools } : {}),
    ...(preToolUse.length > 0 ? { preToolUse } : {}),
  };
}
