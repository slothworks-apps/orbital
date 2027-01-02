import type { ReactNode } from 'react'
import type { StandingDraft } from '@orbital/shared/standing'
import { useShallow } from 'zustand/react/shallow'
import { modelNameForId } from '../../lib/models'
import type { DraftNames, StateWords } from '../../lib/standing'
import { useOrbital } from '../../store/store'

/** Names for what a draft holds only by id. */
export function useDraftNames(): DraftNames {
  const models = useOrbital(useShallow((s) => s.models))
  const dirs = useOrbital(useShallow((s) => s.claudeDirs))
  return {
    model: (id) => modelNameForId(id, models),
    profile: (id) => dirs.find((d) => d.id === id)?.name ?? 'the default one',
  }
}

/** One thing said about an agent: what it is, and how it is set. */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 py-[3px] fs-12.5 leading-[1.45]">
      <span className="w-[92px] flex-none text-ink-900/80">{label}</span>
      <span className="min-w-0 flex-1 text-ink-100 [overflow-wrap:anywhere]">{children}</span>
    </div>
  )
}

/** The mission as the user wrote or read it, its lines kept. */
export function Mission({ draft }: { draft: Pick<StandingDraft, 'mission'> }) {
  return <div data-selectable className="max-h-[220px] overflow-y-auto fs-12.5 leading-[1.5] whitespace-pre-wrap text-pretty text-ink-300 [overflow-wrap:anywhere]">{draft.mission}</div>
}

/**
 * What an agent does, as a mark: a disc at work, as a session's; a crescent
 * asleep or held; two bars paused. Nothing of it moves or calls.
 */
export function StandingMark({ mark }: { mark: StateWords['mark'] }) {
  return (
    <svg aria-hidden viewBox="0 0 10 10" className={`block size-[10px] shrink-0 ${mark === 'working' ? 'text-accent' : 'text-ink-900/70'}`}>
      {mark === 'working' ? <circle cx="5" cy="5" r="3.5" fill="currentColor" />
        : mark === 'paused' ? <path d="M3 2v6M7 2v6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          : <path d="M8.6 6.4A4 4 0 1 1 4 1.2a3.3 3.3 0 0 0 4.6 5.2Z" fill="currentColor" />}
    </svg>
  )
}
