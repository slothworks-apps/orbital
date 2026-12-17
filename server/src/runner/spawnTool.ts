import { createSdkMcpServer, tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import * as z from 'zod/v4';
import { VIEW_TOOL_NAME } from '@orbital/shared/views';
import { archiveSessionTool, listSessionsTool, type SessionKeeper } from './sessionsTools.js';
import { controlTools, type ControlCall } from './controlTools.js';
import type { SessionTools } from './runner.js';

/**
 * The in-process MCP server every Orbital session gets, holding the one tool
 * that lets it start another Orbital session (spec
 * 2026-09-30-a-session-spawns-sessions-design). The CLI sees the tool as
 * `mcp__orbital__spawn_session`, so a call goes through the same permission
 * path as any other tool.
 */
export const ORBITAL_MCP_SERVER = 'orbital';

export interface SpawnInput {
  prompt: string;
  cwd?: string;
  model?: string;
  /** Another group member's id: the session starts there (spec 2026-10-19-member-grants-design § 3). */
  machine?: string;
  /** Tag names: given, all of the child's hand-picked tags, in place of the parent's. */
  tags?: string[];
  /** A profile (Claude directory) name: given, the child runs under it rather than the parent's. */
  profile?: string;
}

export interface SpawnResult {
  sessionId: string;
  cwd: string;
  /** Something the model should pass on, said after the start: a profile another device did not have, say. */
  note?: string;
}

/** The rejection of a tag name no tag has, the same here and on another device. */
export function unknownTagMessage(name: string): string {
  return `no tag named "${name}"; a spawn does not create tags`;
}

/**
 * What another member answers it applied of the tags and profile asked of a
 * spawn there (spec 2026-12-16-orbital-mentions-in-the-composer-design §
 * `spawn_session`). `profileFallback`: it had no profile of the name asked,
 * and `profile` is its default's.
 */
export interface SpawnApplied {
  tags: string[];
  profile: string;
  profileFallback: boolean;
}

/**
 * The note on a spawn on another member, from what was asked and what it
 * answers it applied. An answer without `applied` is from an older Orbital,
 * which ignored both; nothing asked, nothing to say.
 */
export function memberSpawnNote(asked: { tags?: string[]; profile?: string }, applied: unknown): string | undefined {
  const askedTags = asked.tags !== undefined;
  const askedProfile = asked.profile !== undefined;
  if (!askedTags && !askedProfile) return undefined;
  const a = typeof applied === 'object' && applied !== null ? (applied as Partial<SpawnApplied>) : null;
  if (!a || typeof a.profile !== 'string' || !Array.isArray(a.tags)) {
    const what = askedTags && askedProfile ? 'tags and profile were' : askedTags ? 'tags were' : 'profile was';
    return `The ${what} not applied: that device runs an older version of Orbital, which does not know them.`;
  }
  if (askedProfile && a.profileFallback === true) {
    return `That device has no profile named "${asked.profile}", so the session runs under its default profile, "${a.profile}".`;
  }
  return undefined;
}

/** Starts a session on behalf of `parentId`; rejects with a message the model can relay. */
export type Spawner = (parentId: string, input: SpawnInput) => Promise<SpawnResult>;

/**
 * The model is told this is not delegation, because the tool is otherwise an
 * attractive way to parallelise its own work — and nothing but these words
 * stands between it and a chain of sessions (spec § Chains).
 */
const DESCRIPTION = [
  'Start a new, separate Orbital session: its own conversation, its own planet on the map, running independently of this one.',
  'Use it ONLY when the user explicitly asks for a new or separate session (for example "start a new session for…", "open another session that…").',
  'It is not a way to delegate or parallelise your own work — use subagents for that. Never call it on your own initiative.',
  'The new session inherits this session\'s permission mode. You do not wait for it and never receive its output; the call returns its id as soon as it has started.',
].join(' ');

export function spawnSessionTool(parentId: string, spawn: Spawner) {
  return tool(
    'spawn_session',
    DESCRIPTION,
    {
      prompt: z.string().min(1).describe('The new session\'s first message — the full task, since it shares no context with this session.'),
      cwd: z.string().optional().describe('Working directory for the new session. Defaults to this session\'s directory.'),
      model: z.string().optional().describe('Model for the new session. Defaults to this session\'s model; pass one only if the user asked for it.'),
      machine: z.string().optional().describe('Start it on another group member (its id, from orbital_read list_devices) when the user asked for that device. Its cwd is a path on that device and is required.'),
      tags: z.array(z.string()).optional().describe('Tag names for the new session, in place of the tag it would take from this session; pass them only if the user asked for them. An unknown name is refused; no tag is created.'),
      profile: z.string().optional().describe('Profile (Claude account directory) name to run the new session under. Defaults to this session\'s profile; pass one only if the user asked for it.'),
    },
    async (args) => {
      try {
        const { sessionId, cwd, note } = await spawn(parentId, args);
        return {
          content: [{
            type: 'text' as const,
            text: `Started session ${sessionId} in ${cwd}. It runs on its own; you will not receive its output.${note ? ` ${note}` : ''}`,
          }],
        };
      } catch (err) {
        return {
          content: [{ type: 'text' as const, text: `Could not start the session: ${(err as Error).message}` }],
          isError: true,
        };
      }
    },
  );
}

/**
 * What the mentions the composer writes mean (spec
 * 2026-12-16-orbital-mentions-in-the-composer-design § How the agent knows
 * what a mention means). Kept short: every session with the tools they feed
 * pays for it.
 */
const MENTIONS_INSTRUCTIONS = [
  'The user\'s message may mention Orbital things:',
  '- `#session:<title> (<session id>)` or `#session:<title> (<session id> on <device id>)`: another Orbital session; its id, and the device id as `machine`, are what orbital_read and orbital_act take.',
  '- `#device:<name> (<device id>)`: a device of the group; its id is spawn_session\'s `machine`. `#device:<name> (this device)` means here: pass no `machine`.',
  '- `#tag:<name>`, `#profile:<name>`, `#model:<value>`: the values of spawn_session\'s `tags`, `profile` and `model`; a tag or profile name with whitespace is in double quotes.',
].join('\n');

/**
 * The session's `orbital` server: `spawn_session` when the Runner can spawn,
 * `list_sessions` and `archive_session` when it can look after sessions,
 * `orbital_operations`, `orbital_read` and `orbital_act` when it can call
 * Orbital's own routes, and whatever else Orbital adds (the harness's tools, spec
 * 2026-09-30-session-harness-design § The agent's tools).
 */
export function orbitalMcpServer(
  parentId: string,
  backs: { spawn?: Spawner; keeper?: SessionKeeper; control?: ControlCall },
  extra?: {
    tools?: SdkMcpToolDefinition<any>[]; instructions?: string; getDeviceName?: (id: string) => string | null;
    /** Whether a Labs switch is on, read at each call: an operation of one that is off is not offered. */
    labsOn?: (key: string) => boolean;
  },
) {
  const { spawn, keeper, control } = backs;
  const instructions = [spawn || control ? MENTIONS_INSTRUCTIONS : '', extra?.instructions ?? '']
    .filter((part) => part !== '').join('\n');
  const server = createSdkMcpServer({
    name: ORBITAL_MCP_SERVER,
    ...(instructions ? { instructions } : {}),
    tools: [
      ...(spawn ? [spawnSessionTool(parentId, spawn)] : []),
      ...(keeper ? [listSessionsTool(parentId, keeper), archiveSessionTool(parentId, keeper)] : []),
      ...(control ? controlTools(parentId, control, extra?.getDeviceName, extra?.labsOn) : []),
      ...(extra?.tools ?? []),
    ],
  });
  // A generated view that waits on the user may wait for hours, and the
  // user's `MCP_TOOL_TIMEOUT` is for their own servers, so it must not cut
  // it short. Only a session given `show_view` lifts it; every other keeps
  // the CLI's timeout as before.
  const waitsOnUser = extra?.tools?.some((t) => t.name === VIEW_TOOL_NAME) === true;
  return waitsOnUser ? { ...server, timeout: ORBITAL_TOOL_TIMEOUT_MS } : server;
}

/**
 * The tool-call timeout of Orbital's own MCP server: the most the CLI takes
 * (a timer's limit, about 24 days), in place of `MCP_TOOL_TIMEOUT` or the
 * CLI's default.
 */
export const ORBITAL_TOOL_TIMEOUT_MS = 2_147_483_647;

/**
 * Several features' extra tools as one: each part comes from a feature that
 * is on, and none at all leaves the server without extras.
 */
export function mergeSessionTools(...parts: (SessionTools | undefined)[]): SessionTools | undefined {
  const on = parts.filter((p): p is SessionTools => p !== undefined);
  if (on.length === 0) return undefined;
  const instructions = on.flatMap((p) => (p.instructions ? [p.instructions] : [])).join('\n');
  const disallowedTools = on.flatMap((p) => p.disallowedTools ?? []);
  const preToolUse = on.flatMap((p) => p.preToolUse ?? []);
  return {
    tools: on.flatMap((p) => p.tools),
    allowedTools: on.flatMap((p) => p.allowedTools),
    ...(instructions ? { instructions } : {}),
    ...(disallowedTools.length > 0 ? { disallowedTools } : {}),
    ...(preToolUse.length > 0 ? { preToolUse } : {}),
  };
}
