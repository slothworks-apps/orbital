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
   * Asked for every provider. Tools that share one function are announced to it as one group.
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
  /** The session gets no other tool of Orbital's: it cannot start sessions, look after them or drive Orbital. */
  isolated?: boolean;
  /** Nobody would answer it: the agent's own tools for asking the user are taken away. */
  asksNobody?: boolean;
  /**
   * Asked for every file the agent's own tools are about to change, its
   * subagents' included, in every permission mode. Refuses with the words it
   * returns.
   */
  guardEdit?: (path: string) => string | null;
  /**
   * Asked before every call the agent makes, its subagents' included, in
   * every permission mode, by the name the agent has for the tool. Refuses
   * with the words it returns. Claude only (capability `standing`).
   */
  guardCall?: (tool: string, input: unknown) => string | null;
  /**
   * A folder of shims the session's shell finds first on its PATH, so that
   * what the session's commands run is judged by the program and its arguments
   * as they arrive (spec 2027-01-02-standing-agents-design § What it may do).
   * Claude only.
   */
  shimDir?: string;
  /**
   * The files and folders the session may write to, absolute, whatever its
   * permission mode: for an agent whose sandbox holds them, its commands
   * included. Empty: none. `guardEdit` says the same of one file at a time.
   */
  writesOnly?: readonly string[];
}

/** Several features' tools as one: each part comes from a feature that is on, and none at all is `undefined`. */
export function mergeSessionTools(...parts: (SessionTools | undefined)[]): SessionTools | undefined {
  const on = parts.filter((p): p is SessionTools => p !== undefined);
  if (on.length === 0) return undefined;
  const instructions = on.flatMap((p) => (p.instructions ? [p.instructions] : [])).join('\n');
  const disallowedTools = on.flatMap((p) => p.disallowedTools ?? []);
  const guards = on.flatMap((p) => (p.guardEdit ? [p.guardEdit] : []));
  const calls = on.flatMap((p) => (p.guardCall ? [p.guardCall] : []));
  return {
    tools: on.flatMap((p) => p.tools),
    ...(instructions ? { instructions } : {}),
    ...(disallowedTools.length > 0 ? { disallowedTools } : {}),
    ...(guards.length > 0 ? { guardEdit: (path: string) => guards.map((guard) => guard(path)).find((no) => no !== null) ?? null } : {}),
    ...(calls.length > 0 ? { guardCall: (name: string, input: unknown) => calls.map((guard) => guard(name, input)).find((no) => no !== null) ?? null } : {}),
    ...on.flatMap((p) => (p.writesOnly ? [{ writesOnly: p.writesOnly }] : []))[0],
    ...(on.some((p) => p.isolated) ? { isolated: true } : {}),
    ...(on.some((p) => p.asksNobody) ? { asksNobody: true } : {}),
  };
}
