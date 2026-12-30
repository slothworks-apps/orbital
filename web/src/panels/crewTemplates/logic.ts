/** Settings → Crew templates, the parts worth a test (spec 2026-12-29-crew-design § Templates and the editor). No React, no store. */

import {
  CREW_LIMIT_DEFAULT, CREW_NAME_MAX,
  type CrewAgentFile, type CrewRole, type CrewScope, type CrewTemplate, type CrewTemplateBody,
} from '@orbital/shared/crew'
import { shortenPath } from '../../lib/format'
import { newRole } from '../../store/crew'

/** A template as it is edited: what is saved, and where it is offered. */
export type CrewDraft = CrewTemplateBody & { scope: CrewScope }

export const emptyDraft = (): CrewDraft => ({
  name: '', description: '', leadInstructions: '', limit: CREW_LIMIT_DEFAULT, roles: [newRole('')], scope: { kind: 'global' },
})

export const toDraft = ({ name, description, leadInstructions, limit, roles, scope }: CrewTemplate): CrewDraft =>
  ({ name, description, leadInstructions, limit, roles, scope })

export interface TemplateGroup {
  key: string
  heading: string
  templates: CrewTemplate[]
}

/** 86f THE LIST: every project's first, then a group per project, each A→Z. */
export function groupTemplates(templates: readonly CrewTemplate[]): TemplateGroup[] {
  const groups = new Map<string, TemplateGroup>()
  for (const t of [...templates].sort((a, b) => a.name.localeCompare(b.name))) {
    const key = t.scope.kind === 'project' ? t.scope.root : ''
    const group = groups.get(key) ?? { key, heading: t.scope.kind === 'project' ? shortenPath(t.scope.root).toUpperCase() : 'EVERY PROJECT', templates: [] }
    group.templates.push(t)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key))
}

/** The name, or the name with the first number that makes it free. The server refuses two roles of one name. */
export function freeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((t) => t.trim().toLowerCase()))
  const numbered = (n: number): string => {
    const end = n === 1 ? '' : ` ${n}`
    return `${name.trim().slice(0, CREW_NAME_MAX - end.length)}${end}`
  }
  let n = 1
  while (used.has(numbered(n).toLowerCase())) n++
  return numbered(n)
}

/** Why the draft cannot be saved yet, in the editor's words; null when it can. */
export function draftProblem(draft: CrewDraft): string | null {
  if (!draft.name.trim()) return 'not saved · needs a name'
  const names = draft.roles.map((r) => r.name.trim().toLowerCase())
  if (names.length === 0) return 'not saved · needs a role'
  if (names.includes('')) return 'not saved · a role needs a name'
  if (new Set(names).size < names.length) return 'not saved · two roles have the same name'
  return null
}

/** A copy of an agent file: nothing ties the two together afterwards. */
export const roleFromAgent = (agent: CrewAgentFile, roles: readonly CrewRole[]): CrewRole => ({
  ...newRole(freeName(agent.name, roles.map((r) => r.name))), instructions: agent.instructions, model: agent.model,
})

/** The sentence the crew's routes refuse with, out of a failed request's raw body; null for any other failure. */
export function refusalWords(err: unknown): string | null {
  if (!(err instanceof Error)) return null
  try {
    const { message } = JSON.parse(err.message) as { message?: unknown }
    return typeof message === 'string' && message ? message : null
  } catch {
    return null
  }
}

/** `~/.claude/agents`, `web/.claude/agents`: the folder an agent file is in. */
export const agentFolder = (agent: Pick<CrewAgentFile, 'path' | 'project'>): string =>
  agent.project ? `${agent.project}/.claude/agents` : agent.path.slice(0, agent.path.lastIndexOf('/'))
