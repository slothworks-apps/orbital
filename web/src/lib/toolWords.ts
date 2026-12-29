import { toolActionOf, type ToolAction, type ToolActionKind } from '@orbital/shared/toolActions'
import { runToolName } from './browserBridge'
import type { ChatMessage } from './types'

const WORDS: Partial<Record<ToolActionKind, string>> = {
  shell: 'Shell', edit: 'Edit', read: 'Read', search: 'Search', web: 'Web', subagent: 'Agent', plan: 'Plan', image: 'Image',
}

const WIRE_NAME = /^[a-z0-9]+(?:_[a-z0-9]+)+$/

/** `wait_agent` as `Wait agent`; a name that is no wire name stays as it is. */
export function inWords(name: string): string {
  return WIRE_NAME.test(name) ? `${name[0].toUpperCase()}${name.slice(1).replaceAll('_', ' ')}` : name
}

/**
 * What a row calls a tool. The names Claude Code gives its tools are words
 * and stay; another agent's (`exec_command`) are names for its model, so the
 * row says what the call does.
 */
export function toolWord(name: string | undefined, action?: ToolAction | { kind: ToolActionKind }): string {
  const own = name ?? 'Tool'
  if (action?.kind === 'sessionMessage') return 'Message'
  if (!action || toolActionOf(own).kind !== 'other') return runToolName(own)
  if (action.kind === 'mcp' && 'server' in action) return `${action.server}.${action.tool}`
  if (action.kind === 'edit' && 'change' in action) {
    if (action.change === 'create') return 'Create'
    if (action.change === 'delete') return 'Delete'
    if (action.change === 'move') return 'Move'
  }
  return WORDS[action.kind] ?? inWords(own)
}

export function toolWordOf(toolUse: Pick<ChatMessage, 'toolName' | 'action'>): string {
  return toolWord(toolUse.toolName, toolUse.action)
}
