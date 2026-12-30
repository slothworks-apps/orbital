import { sentMessageOf, startedSessionOf, type ToolAction } from '@orbital/shared/toolActions'
import { primaryTag } from '../lib/primaryTag'
import type { ChatMessage } from '../lib/types'
import { useOrbital } from '../store/store'
import { QuietRow } from './QuietRow'
import { TagDot } from '../ui/TagDot'
import { OpenSessionLink } from './SessionLink'

export type SessionMessageAction = Extract<ToolAction, { kind: 'sessionMessage' }>

const TITLE: Record<SessionMessageAction['does'], string> = { send: 'Message sent', start: 'Session started' }

/**
 * The call that sent a message to another session, or started one with it
 * (canvas 84d SENT TO ANOTHER SESSION). Unfolds to the message.
 */
export function SentMessageRow({
  action,
  toolUse,
  toolResult,
}: {
  action: SessionMessageAction
  toolUse: ChatMessage
  toolResult: ChatMessage
}) {
  const target = action.target ?? startedSessionOf(action, toolResult.text)
  const known = useOrbital((s) => (target ? s.sessions[target]?.title : undefined))
  const hue = useOrbital((s) => {
    const session = target ? s.sessions[target] : undefined
    return session ? (primaryTag(session.tagIds, s.tags)?.hue ?? null) : null
  })
  const name = known ?? action.title ?? 'another session'
  const title = TITLE[action.does]
  return (
    <QuietRow
      glyph="→"
      title={title}
      label={`${title}: ${name}`}
      body={sentMessageOf(action, toolUse.toolInput)}
      action={target && <OpenSessionLink id={target} title={name} />}
    >
      <TagDot hue={hue} />
      <span className="min-w-0 truncate">{name}</span>
    </QuietRow>
  )
}
