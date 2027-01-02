/**
 * Which agent a session runs on, and what can be done with it (spec
 * 2026-12-29-more-than-one-ai-provider-design § 2c). The clients hide a
 * control by capability, never by the provider's name, and the server refuses
 * the operation behind it.
 */

/** The providers this Orbital has a driver for. */
export type ProviderId = 'claude' | 'codex';

/** What the user knows each of them as. */
export const PROVIDER_NAMES: Readonly<Record<ProviderId, string>> = { claude: 'Claude', codex: 'Codex' };

/**
 * Whether this build of Orbital, or of the phone's app, can draw a session of
 * the provider. One it does not know, from a newer Orbital, is shown by name
 * and state and says to update.
 */
export function isKnownProvider(provider: string | undefined): boolean {
  return provider === undefined || Object.hasOwn(PROVIDER_NAMES, provider);
}

/**
 * What to call a provider: the name sent with the session, else the one known
 * here, else its id as a word.
 */
export function providerNameOf(provider: string | undefined, sent?: string | null): string {
  if (sent) return sent;
  const id = provider ?? DEFAULT_PROVIDER;
  if (Object.hasOwn(PROVIDER_NAMES, id)) return PROVIDER_NAMES[id as ProviderId];
  return id.split(/[-_\s]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ') || id;
}

/**
 * The provider of everything stored or sent before providers existed. An id
 * from the database or another device is a plain `string`: a newer Orbital
 * may have written one this one has no driver for.
 */
export const DEFAULT_PROVIDER: ProviderId = 'claude';

/**
 * Experimental: sessions on Codex (spec
 * 2026-12-29-codex-a-working-session-design). Off, none is started, Codex is
 * not looked for and its sessions are not shown anywhere; those that run go
 * on, and come back with the switch.
 */
export const CODEX_ENABLED_KEY = 'codex_enabled';
/** The `codex` this device runs; empty, the first one on the PATH. */
export const CODEX_PATH_KEY = 'codex_executable_path';

/** What a provider's sessions may lack. Each one hides at least one control; add none that nothing reads. */
export const CAPABILITIES = [
  /** Leading a crew: its own edits can be refused while a member works in the same paths. */
  'crew',
  /** Being a member of one: it can be kept to its paths, and its asking the user taken away. */
  'crewMember',
  /** Rounds of a standing agent: each call it makes can be refused before it runs, in every mode. */
  'standing',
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
  /** Adding, changing and removing them, which Orbital does in Claude's own configuration. */
  'mcpConfig',
  /** Taking the conversation back to before a message. */
  'rewind',
  /** A new session from a copy of the conversation. */
  'fork',
  /** The same on another device: the whole conversation is a file Orbital can send there. */
  'forkElsewhere',
  /** Shrinking the context on request. */
  'compact',
  /**
   * Orbital's own one-shot questions about a session, asked of its own
   * provider: a name, a walkthrough's narration, a handoff's summary, a
   * harness's reviewer.
   */
  'helperQueries',
  /** Ending the agent's own program in a terminal, to take its session over. */
  'endsTerminal',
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
  /** One line: what the session does in it without asking, and in general. */
  description: string;
  /** A second line: what it asks for. Null for a mode whose `description` says it all, and for one that never asks. */
  asksFor: string | null;
  /** Nothing is ever asked in it. The one meaning that looks the same for every provider. */
  neverAsks: boolean;
  /** An agent of the provider's answers what it asks, in the user's place. Absent: the user does. */
  reviewed?: boolean;
  family: PermissionModeFamily;
}

/**
 * What decides in a mode: whether each `action` is asked about, as Claude has
 * it, or a `sandbox` that everything runs in, which is asked about only to be
 * left. A `plan` mode changes nothing until a plan is approved. The families
 * look different, so that one's mode is not taken for the other's.
 */
export type PermissionModeFamily = 'action' | 'sandbox' | 'plan';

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
  /** How many tokens its context holds; null or absent until a session has run on it, where the provider does not list it. */
  contextWindow?: number | null;
}

/**
 * Whether a session can be started on a provider now. `checking`: it is
 * being asked and has not answered yet; ask again. A word a client does not
 * know means it cannot.
 */
export type ProviderStatus = 'ready' | 'off' | 'not_found' | 'too_old' | 'not_logged_in' | 'failed' | 'checking';

/** The provider's own program, as it was found on the device. */
export interface ProviderProgram {
  path: string;
  /** Null for one that did not say. */
  version: string | null;
}

/** A provider sessions can run on, as `GET /api/providers` lists it. */
export interface ApiProvider {
  id: string;
  /** What the user knows it as. */
  name: string;
  status: ProviderStatus;
  /** Why it is not ready, in a sentence for the user; null when it is, and while it is being asked. */
  message: string | null;
  /**
   * What was found, also where it is too old or failed. Null where nothing
   * was, while it is being asked, and for a provider that needs no program.
   */
  program?: ProviderProgram | null;
  /** The oldest version of the program Orbital works with; null where it needs none. */
  lowestVersion?: string | null;
  /**
   * The models a session can be started with. Null where they are not known,
   * and for Claude, whose models go by the profile (`GET /api/models`).
   */
  models: ProviderModel[] | null;
  capabilities: Capabilities;
  modes: PermissionModes;
  /** Of one that is switched off, for Settings on the device itself: how many of its sessions are at work, or wait for an answer, all the same. */
  running?: number;
}

/** The effort to run a model at: the wanted one while the model has it, else its own default; null for a model without levels. */
export function effortFor(
  model: Pick<ProviderModel, 'efforts' | 'defaultEffort'> | undefined, wanted: string | null | undefined,
): string | null {
  if (!model || model.efforts.length === 0) return null;
  if (wanted && model.efforts.some(({ id }) => id === wanted)) return wanted;
  return model.defaultEffort ?? model.efforts[0].id;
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

/** The `error` of a choice the provider does not have; the answer's `message` says what there is. */
export const UNKNOWN_MODEL = 'unknown_model';
export const INVALID_EFFORT = 'invalid_effort';

/** The `error` of taking over a session whose program Orbital cannot end: the user closes it there. */
export const STILL_OPEN = 'still_open';

/** The `error` of a conversation the session's provider did not hand over. */
export const HISTORY_UNAVAILABLE = 'history_unavailable';

/** The `error` of a refused operation; the answer's `message` names the operation. */
export const UNSUPPORTED_BY_PROVIDER = 'unsupported_by_provider';

/**
 * Named in the hello of a device or a phone's app that knows sessions can run
 * on a provider beside Claude. One that does not name it gets such a session
 * by its name and state alone (`outdatedClientNotice`).
 */
export const PROVIDERS_CAPABILITY = 'providers';

/** The `error` of a write to a session its client is too old for; the answer's `message` says what to do. */
export const CLIENT_TOO_OLD = 'client_too_old';

/** The one message such a client is given in place of the conversation. */
export function outdatedClientNotice(providerName: string, client: 'phone' | 'device'): string {
  return `This session runs on ${providerName}. This version of the app can’t show it. `
    + `Update Orbital on this ${client} to read and control it. The session goes on meanwhile.`;
}

/** What a session of one provider was last started with in a folder. A null is what nobody chose. */
export interface LastUsed {
  model: string | null;
  effort: string | null;
  /** The provider's own word (`PermissionModeInfo.id`). */
  permissionMode: string | null;
}
