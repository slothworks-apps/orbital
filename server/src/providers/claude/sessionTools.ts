import type { HookCallbackMatcher, SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';

/** What a feature adds to a session's tools: see `sessionTools` in the Runner's deps. */
export interface SessionTools {
  /** Tools for the session's `orbital` MCP server. */
  tools: SdkMcpToolDefinition<any>[];
  /** Server instructions shown to the model. */
  instructions?: string;
  /** The tools among them that need no permission card. */
  allowedTools: string[];
  /** Tools taken away from the session — the CLI's own included — while the feature is on. */
  disallowedTools?: string[];
  /** `PreToolUse` hooks the feature adds beside Orbital's own. */
  preToolUse?: HookCallbackMatcher[];
}
