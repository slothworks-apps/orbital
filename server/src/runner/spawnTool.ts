import { startedSessionText } from '@orbital/shared/toolActions';
import * as z from 'zod/v4';
import { tool } from '../providers/tools.js';

/**
 * The MCP server every Orbital session gets, with the tools of
 * `orbitalTools`. An agent sees them under its name
 * (`mcp__orbital__spawn_session`), so a call goes through the same
 * permission path as any other tool.
 */
export const ORBITAL_MCP_SERVER = 'orbital';

export interface SpawnInput {
  prompt: string;
  cwd?: string;
  model?: string;
  /** The agent it runs on; absent, the parent's. */
  provider?: string;
  /** How hard its model is to think, where the provider has levels of it. */
  effort?: string;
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
export interface Spawner {
  (parentId: string, input: SpawnInput): Promise<SpawnResult>;
  /** The providers the tool offers; absent, or with one alone, it does not speak of them. */
  providers?(): { id: string; name: string }[];
}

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

/** The parameters that are there only where there is a choice of providers. */
function providerParams(providers: { id: string; name: string }[]) {
  const offered = providers.map(({ id, name }) => `\`${id}\` (${name})`).join(', ');
  return {
    provider: z.string().optional().describe(
      `The agent to run the new session on: ${offered}. Defaults to this session's; pass one only if the user asked for it. `
      + 'On another one than this session\'s, the new session starts in that agent\'s usual permission mode, or in its plan mode when this one may change nothing, and, without `model`, on its default model.',
    ),
    effort: z.string().optional().describe('How hard the model is to think, for an agent whose models have levels of it. Pass one only if the user asked for it.'),
  };
}

export function spawnSessionTool(parentId: string, spawn: Spawner) {
  const providers = spawn.providers?.() ?? [];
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
      ...(providers.length > 1 ? providerParams(providers) : {}),
    },
    async (args) => {
      try {
        const { sessionId, cwd, note } = await spawn(parentId, args as SpawnInput);
        return {
          content: [{
            type: 'text' as const,
            text: `${startedSessionText(sessionId, cwd)} It runs on its own; you will not receive its output.${note ? ` ${note}` : ''}`,
          }],
        };
      } catch (err) {
        return {
          content: [{ type: 'text' as const, text: `Could not start the session: ${(err as Error).message}` }],
          isError: true,
        };
      }
    },
    { asks: true },
  );
}

/**
 * What the mentions the composer writes mean (spec
 * 2026-12-16-orbital-mentions-in-the-composer-design § How the agent knows
 * what a mention means). Kept short: every session with the tools they feed
 * pays for it.
 */
export const MENTIONS_INSTRUCTIONS = [
  'The user\'s message may mention Orbital things:',
  '- `#session:<title> (<session id>)` or `#session:<title> (<session id> on <device id>)`: another Orbital session; its id, and the device id as `machine`, are what orbital_read and orbital_act take.',
  '- `#device:<name> (<device id>)`: a device of the group; its id is spawn_session\'s `machine`. `#device:<name> (this device)` means here: pass no `machine`.',
  '- `#tag:<name>`, `#profile:<name>`, `#model:<value>`: the values of spawn_session\'s `tags`, `profile` and `model`; a tag or profile name with whitespace is in double quotes.',
].join('\n');
