import { endClosesPanel, useOrbital } from '../store/store'
import { ClearDialog } from './ClearDialog'
import { ForkDialog } from './ForkDialog'
import { MakeCrewDialog } from './crew/MakeCrewDialog'
import { EditCrewDialog } from './crew/EditCrewDialog'
import { EndDialog } from './EndDialog'
import { HideDialog } from './HideDialog'
import { TakeOverDialog } from './TakeOverDialog'
import { RemoveWorktreeDialog } from './WorktreeCleanup'
import { endRefused } from '../lib/worktree'

/**
 * Take over, Clear, Hide and End, for whichever session asked: the detail header
 * asks for the selected one, the context menu for any session on the map or
 * in the sidebar without selecting it (spec
 * 2026-10-24-session-context-menu-design) — `dialogSessionId`. One mount
 * serves both, so it lives with the window rather than inside the panel,
 * which draws nothing while no session is open.
 *
 * `standalone`: a detached session window, which is the panel itself, so an
 * End or a Hide never closes it.
 */
export function SessionDialogs({ standalone = false }: { standalone?: boolean }) {
  const dialog = useOrbital((s) => s.ui.dialog)
  const sessionId = useOrbital((s) => s.ui.dialogSessionId ?? s.ui.selectedId)
  const close = () => useOrbital.getState().setDialog(null)
  return (
    <>
      <TakeOverDialog open={dialog === 'take-over'} sessionId={sessionId} onClose={close} />
      <ClearDialog open={dialog === 'clear'} sessionId={sessionId} onClose={close} />
      <ForkDialog
        open={dialog === 'fork' || dialog === 'handoff'}
        mode={dialog === 'handoff' ? 'handoff' : 'fork'}
        sessionId={sessionId}
        onClose={close}
      />
      <MakeCrewDialog />
      <EditCrewDialog />
      <RemoveWorktreeDialog open={dialog === 'remove-worktree'} sessionId={sessionId} onClose={close} />
      <HideDialog open={dialog === 'hide'} sessionId={sessionId} onClose={close} standalone={standalone} />
      <EndDialog
        open={dialog === 'end'}
        sessionId={sessionId}
        onClose={close}
        onEnd={async (endedId, opts) => {
          const answer = await useOrbital.getState().endSession(endedId, opts)
          // Refused (the worktree changed under the confirmation): nothing ended.
          if (endRefused(answer)) return answer
          // `end_closes_panel`: an ended session has nothing left to do here,
          // so the panel goes the way collapse sends it. Not in a detached
          // window, which is the panel itself, and not when the selection
          // has already moved on while the end was in flight — or was never
          // on it, for an End from the context menu.
          if (standalone || !endClosesPanel(useOrbital.getState().settings)) return answer
          useOrbital.setState((s) =>
            s.ui.selectedId === endedId ? { ui: { ...s.ui, selectedId: null } } : s,
          )
          return answer
        }}
      />
    </>
  )
}
