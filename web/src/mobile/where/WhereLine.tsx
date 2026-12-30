import { useLayoutEffect, useState } from 'react'
import { pendingSetup, type ApiSession, type GitLocation } from '../../lib/types'
import { setupGit } from '../../lib/setup'
import { treesCompactText, treesCountText, treesHeadText, whereFormOf } from '../../lib/whereForm'
import { FullTextTip } from '../FullTextTip'
import { basename } from '../format'
import { COUNT_MARK_GAP_PX, GAP_PX, MARK_GAP_PX, charPxOf, fitWhere } from './fit'
import { TreeMark } from './marks'
import { useSessionDeviceName } from '../useDevice'
import { SheetPresence } from '../ui'
import { BranchSheet } from './BranchSheet'
import { TreesSheet } from './TreesSheet'
import { useTextScaleVersion } from '../../lib/textScale'
import { PROVIDER_INK } from '../../ui/ProviderMark'

/**
 * The line under a session's title — project · ⎇ branch · worktree count —
 * in the session list row (9a) and the session screen's header (9b), as
 * canvas `Feature - Git worktree` 2h draws it (spec
 * 2026-10-07-live-working-tree-design, The phone).
 *
 * Form A: the branch, then "+3 worktrees" when running subagents work in
 * other trees. Form B, on the default branch in the main checkout: "3
 * worktrees" in place of ⎇ main. `lib/whereForm.ts` decides, as it does for
 * the desktop. A session in a worktree draws the tree mark where ⎇ stands.
 * What gives way in a narrow row is `fit.ts`'s. The count takes the line's
 * own ink: it is orientation, not an alert.
 *
 * In the list the row is the one tap target, so the count is only text and
 * its words join the row's name. In the header the count is a button whose ▾
 * opens the list of trees, and a tap on the project and branch opens the
 * branch sheet: both uncut, then the line changes and the pull request as the
 * desktop's tooltips say them. Outside git the tap only shows the project
 * uncut (`FullTextTip`).
 */

/** 2h: the header's ▾ and the gap before it, which the count pays for in the fit. */
const CARET_PX = 13

const VARIANTS = {
  list: { fontPx: 11, text: 'fs-11', ink: 'text-ink-900/70', dimInk: 'text-ink-900/65' },
  header: { fontPx: 10.5, text: 'fs-10.5', ink: 'text-ink-900/65', dimInk: 'text-ink-900/65' },
} as const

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
  variant,
  dim = false,
  provider,
  device,
}: {
  session: ApiSession
  /** The tag's colour, or the neutral one. */
  dotColor: string
  variant: 'list' | 'header'
  /** The list row's asleep ink. */
  dim?: boolean
  /** The provider the session runs on, first after the dot once one session is not Claude's (canvas 84g). */
  provider?: string | null
  /** The device the session runs on, leading the line after the dot while two or more devices show (canvas 50j). */
  device?: string
}) {
  const [ref, width, measuredFontPx] = useWidth()
  const [open, setOpen] = useState(false)
  const [branchOpen, setBranchOpen] = useState(false)
  const mac = useSessionDeviceName(session.id) ?? 'the Mac'
  const v = VARIANTS[variant]
  const header = variant === 'header'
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
  const charPx = charPxOf(width === null ? v.fontPx : (measuredFontPx ?? v.fontPx))
  // The names that lead the line and their separators take their share before the rest is fitted.
  const leadPx = [provider, device].reduce((sum, name) => sum + (name ? (name.length + 1) * charPx + 2 * GAP_PX : 0), 0)
  const fit = fitWhere({
    project,
    branch,
    inWorktree,
    form,
    availPx: width === null ? null : width - leadPx,
    charPx,
    caretPx: header ? CARET_PX : 0,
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
        {header && (
          <span aria-hidden className="fs-8 text-ink-900/60">
            ▾
          </span>
        )}
      </span>
    )

  const place = (
    <>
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
    </>
  )

  return (
    <>
      <span
        ref={ref}
        className={['flex min-w-0 items-center gap-1.5 whitespace-nowrap font-mono', v.text, dim ? v.dimInk : v.ink].join(' ')}
      >
        {header && git && !setup ? (
          // A 44 px hit area reaching above and below the line, like the count's.
          <button
            type="button"
            aria-label={`${project}, branch ${git.ref}. Opens its line changes and pull request.`}
            aria-haspopup="dialog"
            aria-expanded={branchOpen}
            onClick={() => setBranchOpen(true)}
            className="-my-[15px] flex min-w-0 items-center gap-1.5 py-[15px]"
          >
            {place}
          </button>
        ) : header ? (
          // The header's project, cut to fit, read whole on a tap.
          <FullTextTip
            text={[project, branch].filter(Boolean).join(' · ⎇ ')}
            cut={fit.project !== project || fit.branch !== branch}
            mono
            className="flex items-center gap-1.5"
          >
            {place}
          </FullTextTip>
        ) : (
          place
        )}
        {count && sep}
        {count &&
          (header ? (
            // 2h: a 44 px hit area reaching above and below the line, nothing drawn for it.
            <button
              type="button"
              aria-label={`${treesHeadText(form)} with running subagents. Opens the list.`}
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen(true)}
              className="-mx-1.5 -my-[15px] flex shrink-0 items-center px-1.5 py-[15px]"
            >
              {count}
            </button>
          ) : (
            <>
              <span aria-hidden className="flex shrink-0">
                {count}
              </span>
              {/* 2h ONE TARGET: the count's words join the row's name. */}
              <span className="sr-only">, {treesHeadText(form)} busy</span>
            </>
          ))}
      </span>
      <SheetPresence>{open && <TreesSheet session={session} onClose={() => setOpen(false)} />}</SheetPresence>
      <SheetPresence>
        {branchOpen && <BranchSheet session={session} mac={mac} onClose={() => setBranchOpen(false)} />}
      </SheetPresence>
    </>
  )
}
