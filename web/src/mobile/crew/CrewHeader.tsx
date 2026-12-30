import type { ReactNode } from 'react'
import { useMobile } from '../state'

/** The head of the crew's two screens (canvas `Feature - Crew` 86h): ‹, what it is, and whose; `row` is the state row under it. */
export function CrewHeader({ title, under, row }: { title: string; under: string; row?: ReactNode }) {
  const goBack = useMobile((s) => s.goBack)
  return (
    <>
      <div className="flex h-13 items-center gap-0.5 px-1.5">
        <button
          type="button"
          aria-label="Back"
          onClick={() => goBack()}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] fs-28 leading-none text-ink-200/85"
        >
          ‹
        </button>
        <div className="min-w-0 flex-1 pr-3">
          <h1 className="truncate fs-16.5 font-bold">{title}</h1>
          <div className="mt-0.5 truncate font-mono fs-10.5 text-ink-900/75">{under}</div>
        </div>
      </div>
      {row}
    </>
  )
}
