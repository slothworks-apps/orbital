import { useState, type ReactNode } from 'react'
import { cannotBeUndone, type HoustonStep } from '@orbital/shared/houston'
import { useOrbital } from '../store/store'
import { StepFields, hasValues } from './fields'
import { StateMark } from './glyphs'
import { CannotBeUndone, Line, useTouch } from './parts'
import { leaveOut, type ItemState, type RunItem } from './store'
import { stateWords } from './targets'
import { stepLine, stepNote, type Names } from './words'

/** The rows of a list (`Feature - Houston` 88e 8, 88f 10), hairlines between them. */
export function Rows({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-line/10">{children}</div>
}

/** One step: its mark or number, what it does, a quiet line under it, and what stands on the right. */
function Row({ mark, step, names, sub, selectable = false, right, dim = false, onToggle, open = false, children }: {
  mark: ReactNode
  step: HoustonStep
  names: Names
  sub?: string | null
  /** The line under it is worth copying: why the step failed. */
  selectable?: boolean
  right?: ReactNode
  dim?: boolean
  onToggle?: () => void
  open?: boolean
  children?: ReactNode
}) {
  const touch = useTouch()
  const words = (
    <>
      <span className={`${touch ? 'fs-14.5' : 'fs-13.5'} min-w-0 leading-normal [overflow-wrap:anywhere] ${dim ? 'text-ink-900/85' : 'text-ink-600/88'}`}>
        <Line pieces={stepLine(step, names)} />
      </span>
      {cannotBeUndone(step) && <CannotBeUndone />}
      {sub && <span data-selectable={selectable || undefined} className="line-clamp-3 basis-full fs-12.5 leading-normal text-ink-900/85 [overflow-wrap:anywhere]">{sub}</span>}
    </>
  )
  const body = 'flex min-w-0 flex-1 flex-wrap items-center gap-x-[9px] gap-y-[3px]'
  return (
    <div className={touch ? 'py-[11px]' : 'py-[9px]'}>
      <div className="flex items-start gap-[11px]">
        <span className={`grid w-4 flex-none place-items-center font-mono fs-11 ${touch ? 'h-[22px]' : 'h-5'} ${dim ? 'text-ink-900/85' : 'text-ink-100'}`}>
          {mark}
        </span>
        {onToggle ? (
          // The phone opens a step by a tap anywhere on it (88g 8).
          <button type="button" aria-expanded={open} onClick={onToggle} className={`${body} cursor-pointer border-0 bg-transparent p-0 text-left`}>
            {words}
          </button>
        ) : (
          <div className={body}>{words}</div>
        )}
        {right}
      </div>
      {children}
    </div>
  )
}

/** A list that waits for its one click: a step opens to its values, × leaves it out. */
export function WaitingSteps({ steps, names }: { steps: HoustonStep[]; names: Names }) {
  const touch = useTouch()
  const [openId, setOpenId] = useState<string | null>(null)
  const sessions = useOrbital((s) => s.sessions)
  const now = Date.now()
  return (
    <Rows>
      {steps.map((step, i) => {
        const open = step.id === openId
        const values = hasValues(step)
        const toggle = values || touch ? () => setOpenId(open ? null : step.id) : undefined
        const session = (step.op === 'end_session' || step.op === 'interrupt_session') && 'id' in step.session ? sessions[step.session.id] : undefined
        return (
          <Row
            key={step.id} mark={i + 1} step={step} names={names} open={open} onToggle={toggle}
            sub={open ? null : session ? stateWords(session, now) : stepNote(step, names)}
            right={
              <span className={`flex flex-none items-center gap-3 text-ink-900/85 ${touch ? 'h-[22px]' : 'h-5'}`}>
                {toggle && <span aria-hidden className="fs-9">{open ? '▴' : '▾'}</span>}
                {!touch && (
                  <button
                    type="button" aria-label="Leave this step out" title="Leave this step out" onClick={() => leaveOut(step.id)}
                    className="-m-1.5 cursor-pointer border-0 bg-transparent p-1.5 fs-15 leading-none text-inherit hover:text-ink-100"
                  >
                    ×
                  </button>
                )}
              </span>
            }
          >
            {open && (
              <div className={`flex flex-col pb-1 pl-[27px] ${touch ? 'gap-3 pt-3' : 'gap-2 pt-[9px]'}`}>
                <StepFields step={step} names={names} />
                {touch && (
                  <button
                    type="button" onClick={() => leaveOut(step.id)}
                    className="h-11 self-start border-0 bg-transparent p-0 fs-14 font-semibold text-sky"
                  >
                    Leave this step out
                  </button>
                )}
              </div>
            )}
          </Row>
        )
      })}
    </Rows>
  )
}

const STATE_WORDS: Record<ItemState, string> = { done: 'done', running: 'running', failed: 'failed', pending: 'not run', skipped: 'not run' }

/**
 * A list that runs or ran. `over`: nothing runs any more, so what is still
 * ahead is said as not run. `words`: the state in words on the right; a
 * finished list says only what did not run (88d).
 */
export function RanSteps({ items, names, over, words = true }: { items: readonly RunItem[]; names: Names; over: boolean; words?: boolean }) {
  const touch = useTouch()
  return (
    <Rows>
      {items.map((item) => {
        const { state, step } = item
        const waits = state === 'pending' || state === 'skipped'
        const word = item.undone ? 'undone' : waits ? (over || state === 'skipped' ? STATE_WORDS[state] : '') : words ? STATE_WORDS[state] : ''
        return (
          <Row
            key={step.id} mark={<StateMark state={state} />} step={step} names={names} dim={waits} sub={item.error} selectable
            right={
              <span className={`flex-none font-mono fs-10.5 ${touch ? 'leading-[22px]' : 'leading-5'} ${state === 'failed' ? 'text-ink-100' : 'text-ink-900/85'}`}>
                {word}
              </span>
            }
          />
        )
      })}
    </Rows>
  )
}
