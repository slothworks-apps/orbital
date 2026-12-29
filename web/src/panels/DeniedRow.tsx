import { actionOf, shellCommandOf } from '@orbital/shared/toolActions'
import { homePath } from '../lib/format'
import type { ChatMessage } from '../lib/types'
import { QuietRow } from './QuietRow'
import { salientInput } from './ToolRow'

/** What the server writes as the result of a call the user denied, where the agent has no words of its own for it. */
const DECLINED = 'Declined.'

export function wasDeclined(toolResult: ChatMessage | undefined): boolean {
  return toolResult?.isError === true && toolResult.text === DECLINED
}

/** A call the user denied (canvas 84d CODEX · AFTER DENY): it never ran, so it is not a tool row. Unfolds to the whole command. */
export function DeniedRow({ toolUse }: { toolUse: ChatMessage }) {
  const action = actionOf(toolUse)
  const about = homePath(salientInput(action, toolUse.toolInput) || (toolUse.toolName ?? 'the request'))
  return (
    <QuietRow
      glyph="✕"
      title="Denied"
      label={`Denied: ${about}`}
      mono
      body={action.kind === 'shell' ? shellCommandOf(toolUse.toolInput) : undefined}
    >
      <span className="min-w-0 truncate">{about}</span>
    </QuietRow>
  )
}
