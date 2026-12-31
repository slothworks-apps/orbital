import { useLayoutEffect, useState } from 'react'
import { pendingSetup, type ApiSession, type GitLocation } from '../../lib/types'
import { setupGit } from '../../lib/setup'
import { treesCompactText, treesCountText, treesHeadText, whereFormOf } from '../../lib/whereForm'
import { basename } from '../format'
import { COUNT_MARK_GAP_PX, GAP_PX, MARK_GAP_PX, charPxOf, fitWhere } from './fit'
import { TreeMark } from './marks'
import { useTextScaleVersion } from '../../lib/textScale'
import { PROVIDER_INK } from '../../ui/ProviderMark'

/**
 * The line under a session's title in the list (9a) — project · ⎇ branch ·
 * worktree count — as canvas `Feature - Git worktree` 2h draws it (spec
 * 2026-10-07-live-working-tree-design, The phone). An open session says the
 * same in Session details.
 *
 * Form A: the branch, then "+3 worktrees" when running subagents work in
 * other trees. Form B, on the default branch in the main checkout: "3
 * worktrees" in place of ⎇ main. `lib/whereForm.ts` decides, as it does for
 * the desktop. A session in a worktree draws the tree mark where ⎇ stands.
 * What gives way in a narrow row is `fit.ts`'s. The count takes the line's
 * own ink: it is orientation, not an alert.
 *
 * The row is the one tap target, so the count is only text and its words join
 * the row's name.
 */

/** The size the line is set in before it is measured. */
const FONT_PX = 11

/**
 * The element's laid-out width and font size, kept current; null until
 * measured (and in jsdom, which lays nothing out). The font size is read, not
 * assumed, because the system's text size scales it (spec 2026-10-27-text-size-design).
 */
function useWidth(): [(el: HTMLElement | null) => void, number | null, number | null] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  const [fontPx, setFontPx] = useState<number | null>(null)
  // A new system text size changes the font without changing the width.
  const scaleVersion = useTextScaleVersion()
  useLayoutEffect(() => {
    if (!el) return
    const read = () => {
      const w = el.getBoundingClientRect().width
      setWidth(w > 0 ? w : null)
      const f = parseFloat(getComputedStyle(el).fontSize)
      setFontPx(f > 0 ? f : null)
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [el, scaleVersion])
  return [setEl, width, fontPx]
}

export function WhereLine({
  session,
  dotColor,
  dim = false,
  provider,
  device,
}: {
  session: ApiSession
  /** The tag's colour, or the neutral one. */
  dotColor: string
  /** The list row's asleep ink. */
  dim?: boolean
  /** The provider the session runs on, first after the dot once one session is not Claude's (canvas 84g). */
  provider?: string | null
  /** The device the session runs on, leading the line after the dot while two or more devices show (canvas 50j). */
  device?: string
}) {
  const [ref, width, measuredFontPx] = useWidth()
  // A worktree launch not started yet: the branch it is getting, or what
  // stands in for one, in italics while it is not a branch (canvas 66d).
  const notStarted = pendingSetup(session)
  const setup = notStarted ? setupGit(notStarted) : null
  const git: GitLocation | null = setup ? setup.git : (session.git ?? null)
  const form = whereFormOf(git, session.otherTrees)
  const inWorktree = git?.worktree ?? false
  const project = basename(session.cwd)
  // Form B draws the worktree count in the branch's place.
  const branch = form.kind === 'trees' ? '' : (git?.ref ?? '')
  const charPx = charPxOf(width === null ? FONT_PX : (measuredFontPx ?? FONT_PX))
  // The names that lead the line and their separators take their share before the rest is fitted.
  const leadPx = [provider, device].reduce((sum, name) => sum + (name ? (name.length + 1) * charPx + 2 * GAP_PX : 0), 0)
  const fit = fitWhere({
    project,
    branch,
    inWorktree,
    form,
    availPx: width === null ? null : width - leadPx,
    charPx,
  })
  const sep = (
    <span aria-hidden className="shrink-0 text-line/30">
      ·
    </span>
  )
  const count =
    fit.count === 'none' ? null : (
      <span className="flex shrink-0 items-center" style={{ gap: COUNT_MARK_GAP_PX }}>
        {fit.count === 'compact' && <TreeMark />}
        <span>{fit.count === 'compact' ? treesCompactText(form) : treesCountText(form)}</span>
      </span>
    )

  return (
    <span
      ref={ref}
      className={['flex min-w-0 items-center gap-1.5 whitespace-nowrap font-mono fs-11', dim ? 'text-ink-900/65' : 'text-ink-900/70'].join(' ')}
    >
      <span aria-hidden className="block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dotColor }} />
      {provider && (
        <>
          <span className={`shrink-0 ${PROVIDER_INK}`}>{provider}</span>
          {sep}
        </>
      )}
      {device && (
        <>
          <span className="min-w-0 shrink truncate text-ink-500/85">{device}</span>
          {sep}
        </>
      )}
      <span className="shrink-0">{fit.project}</span>
      {fit.branch && (
        <>
          {sep}
          <span className="flex min-w-0 items-center" style={{ gap: MARK_GAP_PX }}>
            {inWorktree ? <TreeMark /> : <span aria-hidden>⎇</span>}
            <span className={['truncate', setup?.standIn ? 'italic' : ''].join(' ')}>{fit.branch}</span>
          </span>
        </>
      )}
      {count && (
        <>
          {sep}
          <span aria-hidden className="flex shrink-0">
            {count}
          </span>
          {/* 2h ONE TARGET: the count's words join the row's name. */}
          <span className="sr-only">, {treesHeadText(form)} busy</span>
        </>
      )}
    </span>
  )
}
