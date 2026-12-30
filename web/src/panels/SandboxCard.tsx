import { useState, type ReactNode } from 'react'
import { askedFiles, askedFor, crossingFacts, crossingHeadline, type AskedFile } from '../lib/crossing'
import { DIFF_ADDED_INK_CLASS, DIFF_REMOVED_INK_CLASS } from '../lib/diff'
import { homePath } from '../lib/format'
import { isPhone } from '../lib/platform'
import { sessionProviderName } from '../lib/providers'
import type { PendingVerdictDecision } from '../lib/types'
import { denyAsk } from '../store/denyAsk'
import { expandDiffOnPermission, useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import { ChangeView } from './DiffView'

/** Canvas 84d: what the ask is about, in mono on the darker ground. */
const BOX = 'rounded-[7px] border border-line/12 bg-space/60 font-mono fs-12 text-ink-100'

/**
 * A permission request of an agent whose sandbox decides (canvas 84d CODEX):
 * what the ask leaves the sandbox for, the agent's own reason, and a yes for
 * once or for the session. There is no field for a reason, since none goes
 * with the answer: after Deny the composer offers the place for one.
 */
export function SandboxCard({
  sessionId,
  decision,
  answerable,
}: {
  sessionId: string
  decision: PendingVerdictDecision
  /** False where an answer cannot reach the session now: the ask stays readable. */
  answerable: boolean
}) {
  const providerName = useOrbital((s) => sessionProviderName(s.sessions[sessionId] ?? {}))
  const sent = useOrbital((s) => s.decisionVerdicts[decision.id] !== undefined)
  const resolveDecision = useOrbital((s) => s.resolveDecision)
  const showDiff = useOrbital((s) => expandDiffOnPermission(s.settings))
  const headline = useOrbital((s) => crossingHeadline(decision, { agent: providerName, titleOf: (id) => s.sessions[id]?.title }))
  const facts = crossingFacts(decision, providerName)
  const files = askedFiles(decision)
  const box = askedFor(decision)
  const allow = (forSession: boolean) => resolveDecision(sessionId, { approved: true, ...(forSession ? { forSession } : {}) })

  return (
    <div
      data-sandbox-card
      role="group"
      aria-label={headline}
      className="orbital-card-in flex flex-col gap-[11px] rounded-[11px] border border-warning/45 bg-panel/60 p-3.5 text-ink-100"
    >
      <div className="flex items-center">
        <span className="rounded-[3px] border border-warning/55 px-[7px] py-0.5 font-mono fs-9 tracking-[0.14em] text-warning">
          PERMISSION
        </span>
        <span aria-hidden className="flex-1" />
        <span className="font-mono fs-10.5 text-ink-900/60">{providerName}</span>
      </div>
      <div className="fs-14 font-semibold [text-wrap:pretty]">{headline}</div>
      {files.length > 0 && (
        <div className={`${BOX} overflow-hidden`}>
          {files.map((file, i) => (
            <FileAsked key={file.path} file={file} first={i === 0} opens={showDiff && files.length === 1} />
          ))}
        </div>
      )}
      {box && (
        <pre data-selectable className={`${BOX} m-0 max-h-[320px] overflow-auto whitespace-pre-wrap px-[11px] py-[9px] [overflow-wrap:anywhere]`}>
          {box}
        </pre>
      )}
      {facts && (
        <div data-selectable className="fs-12 leading-[1.5] text-ink-600/85 [overflow-wrap:anywhere] [text-wrap:pretty]">
          {facts}
        </div>
      )}
      {answerable && (
        <Answers
          disabled={sent}
          onAllow={() => allow(false)}
          onAllowForSession={decision.offersSession ? () => allow(true) : undefined}
          onDeny={() => denyAsk(sessionId)}
        />
      )}
    </div>
  )
}

/** One file of the ask: its path, which opens the diff under it, and how much changes. */
function FileAsked({ file, first, opens }: { file: AskedFile; first: boolean; opens: boolean }) {
  const [open, setOpen] = useState(opens)
  const path: ReactNode = <span className="min-w-0 [overflow-wrap:anywhere]">{homePath(file.path)}</span>
  return (
    <div className={first ? '' : 'border-t border-line/8'}>
      <div className={['flex items-center gap-3.5 px-[11px]', isPhone() ? 'min-h-11' : 'py-[9px]'].join(' ')}>
        {file.change ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className={['min-w-0 cursor-pointer text-left hover:text-ink-50 hover:underline', isPhone() ? 'min-h-11' : ''].join(' ')}
          >
            {path}
          </button>
        ) : (
          path
        )}
        <span className="flex-none whitespace-nowrap tabular-nums">
          {file.added ? <span className={DIFF_ADDED_INK_CLASS}>+{file.added}</span> : null}
          {file.added && file.removed ? ' ' : null}
          {file.removed ? <span className={DIFF_REMOVED_INK_CLASS}>−{file.removed}</span> : null}
        </span>
      </div>
      {open && file.change && (
        <div className="max-h-[320px] overflow-y-auto border-t border-line/8 p-2.5">
          <ChangeView change={file.change} />
        </div>
      )}
    </div>
  )
}

function Answers({
  disabled,
  onAllow,
  onAllowForSession,
  onDeny,
}: {
  disabled: boolean
  onAllow: () => void
  /** Only where the ask offers it. */
  onAllowForSession?: () => void
  onDeny: () => void
}) {
  // Canvas 84g, the phone: the yes over the full width, the other two under it.
  if (isPhone()) {
    return (
      <div className="flex flex-wrap gap-2">
        <Button variant="primary-plain" size="ask-touch" className="basis-full" disabled={disabled} onClick={onAllow}>
          {onAllowForSession ? 'Allow once' : 'Allow'}
        </Button>
        {onAllowForSession && (
          <Button variant="outline-touch" size="ask-touch" className="flex-1" disabled={disabled} onClick={onAllowForSession}>
            Allow for session
          </Button>
        )}
        <Button variant="outline-touch" size="ask-touch" className="flex-1" disabled={disabled} onClick={onDeny}>
          Deny
        </Button>
      </div>
    )
  }
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="lit" size="answer" disabled={disabled} onClick={onAllow}>
        Allow
      </Button>
      {onAllowForSession && (
        <Button variant="outline-choice" size="answer" disabled={disabled} onClick={onAllowForSession}>
          Allow for session
        </Button>
      )}
      <Button variant="outline-choice" size="answer" disabled={disabled} onClick={onDeny}>
        Deny
      </Button>
    </div>
  )
}
