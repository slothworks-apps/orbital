import type * as z from 'zod/v4';

/**
 * The tools Orbital gives a session, in a shape that is no provider's: a
 * driver wraps them into its agent's own (`claude/sessionTools.ts`), or has
 * them served over HTTP (`toolServer.ts`). Both are made from this one
 * definition, so a tool has the same name, input and handler everywhere.
 */

/** What a tool answers, in MCP's shape, which every agent reads. */
export interface ToolResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
  [key: string]: unknown;
}

/** One running call, beside its input. */
export interface ToolCall {
  /** The agent's id of the call, the one its transcript row has. Absent where the agent did not say. */
  id?: string;
  /** Aborted when nobody waits for the answer any more. */
  signal?: AbortSignal;
}

/** A call the agent is about to make. */
export interface ToolAttempt {
  id: string;
  input: unknown;
  /** A subagent makes it, not the session's main loop. */
  subagent: boolean;
}

export interface OrbitalTool<Shape extends z.ZodRawShape = any> {
  name: string;
  description: string;
  inputSchema: Shape;
  handler: (args: z.output<z.ZodObject<Shape>>, call?: ToolCall) => Promise<ToolResult>;
  /** Whether the user is asked before it runs, as far as the session's permission mode asks at all. */
  asks: boolean;
  /** Always in front of the agent, where its provider would have it search for tools. */
  alwaysLoad?: boolean;
  /**
   * Sees each call before it runs, and refuses it with the words it returns.
   * Only an agent that announces its calls and tells a subagent's from the
   * main loop's has it asked. Tools that share one function are announced to it as one group.
   */
  beforeCall?: (attempt: ToolAttempt) => string | null;
}

/** Defines a tool, its handler's arguments typed by its schema. */
export function tool<Shape extends z.ZodRawShape>(
  name: string,
  description: string,
  inputSchema: Shape,
  handler: OrbitalTool<Shape>['handler'],
  traits: Pick<OrbitalTool<Shape>, 'asks' | 'alwaysLoad' | 'beforeCall'>,
): OrbitalTool<Shape> {
  return { name, description, inputSchema, handler, ...traits };
}

/** What a feature adds to a session's tools: see `sessionTools` in the Runner's deps. */
export interface SessionTools {
  tools: OrbitalTool[];
  /** What the agent is told of them. */
  instructions?: string;
  /** Tools of the agent's own taken away while the feature is on, by the names it has for them. */
  disallowedTools?: string[];
}

/** Several features' tools as one: each part comes from a feature that is on, and none at all is `undefined`. */
export function mergeSessionTools(...parts: (SessionTools | undefined)[]): SessionTools | undefined {
  const on = parts.filter((p): p is SessionTools => p !== undefined);
  if (on.length === 0) return undefined;
  const instructions = on.flatMap((p) => (p.instructions ? [p.instructions] : [])).join('\n');
  const disallowedTools = on.flatMap((p) => p.disallowedTools ?? []);
  return {
    tools: on.flatMap((p) => p.tools),
    ...(instructions ? { instructions } : {}),
    ...(disallowedTools.length > 0 ? { disallowedTools } : {}),
  };
}
