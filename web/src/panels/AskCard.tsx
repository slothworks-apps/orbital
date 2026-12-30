import { asksToLeaveSandbox } from '../lib/crossing'
import { useOrbital } from '../store/store'
import { DeniedRow } from './DeniedRow'
import { PermissionCard, type PermissionCardProps } from './PermissionCard'
import { SandboxCard } from './SandboxCard'

/** A call the session is stopped on, as the card its request takes: a sandbox's, or one that is asked about by itself. */
export function AskCard(props: PermissionCardProps) {
  const { sessionId, toolUse, offline } = props
  const id = toolUse.toolUseId ?? toolUse.id
  const pending = useOrbital((s) => s.pendingDecisions[sessionId])
  const denied = useOrbital((s) => s.decisionVerdicts[id]?.approved === false)
  if (pending?.id !== id || !asksToLeaveSandbox(pending)) return <PermissionCard {...props} />
  // On the press, before the server has answered it.
  if (denied) return <DeniedRow toolUse={toolUse} />
  return <SandboxCard sessionId={sessionId} decision={pending} answerable={!offline} />
}
