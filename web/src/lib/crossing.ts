import type { Crossing, CrossingFile } from '@orbital/shared/crossing'
import { describeFileChange, type FileChange } from './fileEdit'
import { homePath } from './format'
import { decisionHeadline, inputDetail } from './decisionCard'
import { actionOf, sentMessageOf, shellCommandOf } from '@orbital/shared/toolActions'
import type { PendingDecision, PendingVerdictDecision } from './types'

/**
 * What a permission request says where a sandbox decides, not each action
 * (canvas 84d CODEX): what the ask leaves the sandbox for, and the agent's
 * own reason. Pure: `SandboxCard` and the Desk card draw it.
 */

/**
 * Whether a request is drawn as a sandbox's: it says what it crosses, or a yes
 * can last for the session. Neither ever holds for one that is asked about
 * per action, whose card and its field for a reason stay as they are.
 */
export function asksToLeaveSandbox(decision: PendingDecision): decision is PendingVerdictDecision & { kind: 'permission' } {
  return decision.kind === 'permission' && (decision.crossing !== undefined || decision.offersSession === true)
}

function filesHeadline(files: readonly CrossingFile[]): string {
  const outside = files.filter((f) => f.outside).length
  if (files.length === 1) return outside ? 'Change a file outside this folder?' : 'Change this file?'
  if (outside === files.length) return `Change ${files.length} files outside this folder?`
  return outside ? `Change ${files.length} files, ${outside} outside this folder?` : `Change ${files.length} files?`
}

const REACH: Record<Crossing['kind'], string> = {
  network: 'Reach the network?',
  outsideFolder: 'Work outside this folder?',
  other: 'Do more than the sandbox allows?',
}

/** The session a request wants to write to, and what; null for any other request. */
export function askedMessage({ action, toolName, input }: PendingVerdictDecision): { target: string; title?: string; text: string } | null {
  const known = actionOf({ action, toolName, toolInput: input })
  if (known.kind !== 'sessionMessage' || known.does !== 'send' || !known.target) return null
  const text = sentMessageOf(known, input)
  return text === undefined ? null : { target: known.target, title: known.title, text }
}

/**
 * `brief`: the Desk card, which has no line for the facts, so its question
 * names the network. `agent`: the name of the session's provider. `titleOf`: what a session the client knows is called.
 */
export function crossingHeadline(
  decision: PendingVerdictDecision,
  { brief = false, agent, titleOf }: { brief?: boolean; agent?: string; titleOf?: (sessionId: string) => string | null | undefined } = {},
): string {
  const { crossing } = decision
  const message = askedMessage(decision)
  if (message) return `Send this message to ${titleOf?.(message.target) || message.title || message.target}?`
  if (!crossing) return decisionHeadline(decision, agent)
  if (crossing.files?.length) return filesHeadline(crossing.files)
  if (commandOf(decision) === null || (brief && crossing.kind === 'network')) return REACH[crossing.kind]
  return 'Run this outside the sandbox?'
}

/** The line under the ask: what it needs, then the reason in the agent's own words. Null when neither is known. */
export function crossingFacts({ crossing, description }: PendingVerdictDecision, providerName: string): string | null {
  const reason = crossing ? crossing.reason : (description ?? null)
  const needs =
    crossing?.kind === 'network'
      ? `Needs the network${crossing.host ? `: ${crossing.host}` : ''}.`
      : crossing?.kind === 'outsideFolder'
        ? `The session’s folder is ${homePath(crossing.folder)}.`
        : null
  return [needs, reason?.trim() ? `${providerName}: “${reason.trim()}”` : null].filter(Boolean).join(' ') || null
}

export interface AskedFile extends CrossingFile {
  /** What is done to it, where the ask says; null leaves the path alone. */
  change: FileChange | null
}

/** The files of an ask, each with its diff. Several are asked about by one call, whose input lists them. */
export function askedFiles(decision: PendingVerdictDecision): AskedFile[] {
  const { crossing, input } = decision
  const listed = Array.isArray(input.changes) ? (input.changes as unknown[]) : null
  return (crossing?.files ?? []).map((file, i) => ({ ...file, change: listed ? changeIn(listed[i]) : ownChange(decision) }))
}

function ownChange(decision: PendingVerdictDecision): FileChange | null {
  return describeFileChange(actionOf({ ...decision, toolInput: decision.input }), decision.input, undefined, false)
}

function changeIn(change: unknown): FileChange | null {
  const { path, from } = (change ?? {}) as { path?: unknown; from?: unknown }
  if (typeof path !== 'string') return null
  return describeFileChange({ kind: 'edit', change: typeof from === 'string' ? 'move' : 'patch', path }, change, undefined, false)
}

function commandOf({ action, toolName, input }: PendingVerdictDecision): string | null {
  return actionOf({ action, toolName, toolInput: input }).kind === 'shell' ? (shellCommandOf(input) ?? null) : null
}

/** What the ask is about, in one box: the command, or whatever else was sent. Files have their own. */
export function askedFor(decision: PendingVerdictDecision): string | null {
  if (decision.crossing?.files?.length) return null
  return commandOf(decision) ?? askedMessage(decision)?.text ?? inputDetail(decision.input)
}

/** The same on one line, for a card on the map and for the row a refusal leaves. */
export function askedForInBrief(decision: PendingVerdictDecision): string | null {
  const files = decision.crossing?.files
  if (files?.length) return `${homePath(files[0].path)}${files.length > 1 ? ` and ${files.length - 1} more` : ''}`
  return commandOf(decision) ?? askedMessage(decision)?.text ?? null
}
