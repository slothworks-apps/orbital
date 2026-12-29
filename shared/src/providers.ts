/**
 * Which agent a session runs on, and what can be done with it (spec
 * 2026-12-29-more-than-one-ai-provider-design § 2c). The clients hide a
 * control by capability, never by the provider's name, and the server refuses
 * the operation behind it.
 */

/** The providers this Orbital has a driver for. */
export type ProviderId = 'claude' | 'codex';

/**
 * The provider of everything stored or sent before providers existed. An id
 * from the database or another device is a plain `string`: a newer Orbital
 * may have written one this one has no driver for.
 */
export const DEFAULT_PROVIDER: ProviderId = 'claude';

/**
 * Experimental: sessions on Codex (spec
 * 2026-12-29-codex-a-working-session-design). Off, none is started and
 * Codex is not looked for; the sessions there are can be read.
 */
export const CODEX_ENABLED_KEY = 'codex_enabled';
/** The `codex` this device runs; empty, the first one on the PATH. */
export const CODEX_PATH_KEY = 'codex_executable_path';

/** What a provider's sessions may lack. Each one hides at least one control; add none that nothing reads. */
export const CAPABILITIES = [
  /** Changing the model of a session that exists. */
  'setModel',
  /** Changing its permission mode. */
  'setMode',
  /** Listing the agent's slash commands. */
  'commands',
  /** The full breakdown of the context, asked on the side. */
  'contextReport',
  /** Stopping one background task or subagent. */
  'stopTask',
  /** Listing, logging in, switching and restarting MCP servers. */
  'mcp',
  /** Taking the conversation back to before a message. */
  'rewind',
  /** A new session from a copy of the conversation. */
  'fork',
  /** Shrinking the context on request. */
  'compact',
  /**
   * Orbital's own one-shot questions about a session, asked of its own
   * provider: a name, a walkthrough's narration, a handoff's summary, a
   * harness's reviewer.
   */
  'helperQueries',
  /** Starting a session with a progress list. */
  'progressList',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export type Capabilities = Readonly<Record<Capability, boolean>>;

/**
 * One permission mode, in the provider's own words: a borrowed name would
 * promise a check that does not happen (adr
 * a-permission-mode-is-the-providers-own-word).
 */
export interface PermissionModeInfo {
  /** What is stored and sent. It means something only together with the provider. */
  id: string;
  name: string;
  /** One line. */
  description: string;
}

/** The modes a provider's sessions can run in. */
export interface PermissionModes {
  list: readonly PermissionModeInfo[];
  /** The id of the one a session starts in when nobody chose. */
  default: string;
  /** The id of the one that allows the least. */
  mostCareful: string;
}

/** How hard a model can be told to think, in the provider's own word. */
export interface ProviderEffort {
  id: string;
  description: string;
}

export interface ProviderModel {
  /** What a session is started with. */
  id: string;
  name: string;
  /** One line, or empty. */
  description: string;
  /** The one a session gets when nobody chose. */
  isDefault: boolean;
  /** Empty for a model without levels. */
  efforts: ProviderEffort[];
  /** The effort's id the model has when nobody chose. */
  defaultEffort: string | null;
  takesImages: boolean;
}

/**
 * Whether a session can be started on a provider now. `checking`: it is
 * being asked and has not answered yet; ask again. A word a client does not
 * know means it cannot.
 */
export type ProviderStatus = 'ready' | 'off' | 'not_found' | 'too_old' | 'not_logged_in' | 'failed' | 'checking';

/** A provider sessions can run on, as `GET /api/providers` lists it. */
export interface ApiProvider {
  id: string;
  /** What the user knows it as. */
  name: string;
  status: ProviderStatus;
  /** Why it is not ready, in a sentence for the user; null when it is, and while it is being asked. */
  message: string | null;
  /**
   * The models a session can be started with. Null where they are not known,
   * and for Claude, whose models go by the profile (`GET /api/models`).
   */
  models: ProviderModel[] | null;
  capabilities: Capabilities;
  modes: PermissionModes;
}

/** A provider this Orbital has no driver for: its sessions can be read, and nothing can be asked of them. */
export const NO_CAPABILITIES = Object.fromEntries(CAPABILITIES.map((c) => [c, false])) as Capabilities;

/**
 * Whether a session has a capability, wherever it came from. One without the
 * field is from an older Orbital, whose sessions were all Claude's with
 * everything. One whose field does not name the capability is from an Orbital
 * that did not know it could be lacking, and offered it for every session.
 */
export function sessionHas(
  session: { capabilities?: Partial<Capabilities> | null },
  capability: Capability,
): boolean {
  return session.capabilities?.[capability] !== false;
}

/** The `error` of a launch on a provider that is not ready; the answer's `message` says why. */
export const PROVIDER_UNAVAILABLE = 'provider_unavailable';

/** The `error` of a refused operation; the answer's `message` names the operation. */
export const UNSUPPORTED_BY_PROVIDER = 'unsupported_by_provider';
