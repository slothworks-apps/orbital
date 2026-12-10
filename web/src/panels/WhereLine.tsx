import { swatch } from '../lib/palette'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement, Ref } from 'react'
import { lineGroups, linesReadout, prAriaLabel } from '../lib/branchStatus'
import type { LinesMode } from '../lib/branchStatus'
import { Tooltip } from '../ui/Tooltip'
import { useAppTextScale } from '../lib/textScale'
import type { BranchLines, BranchPr, GitLocation, OtherTree } from '../lib/types'
import {
  markOf,
  treeList,
  treesAriaLabel,
  treesCompactText,
  treesCountText,
  treesHeadText,
  treesMoreText,
  whereFormOf,
  checkoutKindOf,
} from '../lib/whereForm'
import type { GitMark, WhereForm } from '../lib/whereForm'
import { LineGroups, LinesTooltipContent, PrTooltipContent } from './BranchSuffixes'
import { WhereButton } from './WhereButton'
import { MENU_SEPARATOR } from '../ui/Menu'
import type { MenuEntry } from '../ui/Menu'
import { CopyGlyph, EditorGlyph, FolderGlyph } from '../ui/UtilityButton'
import { copyToClipboard } from '../lib/clipboard'
import { copyPathOrReport, recordError, reportFailure } from '../lib/errors'
import { pathMenuGroups } from '../lib/pathMenu'
import { canShowInFolder, installedEditors, openInEditor, showInFolder } from '../lib/desktop'
import type { InstalledEditor } from '../lib/desktop'
import { COUNT_MARK_GAP_PX, fitTreesRow, fitWhereRow, treesFoldReservePx, whereFoldReservePx } from './whereFit'
import type { CountMode, WhereCount } from './whereFit'

/**
 * The detail header's first line: the path, and where that directory sits in
 * git (canvas `Feature - Git worktree` 1a/1f). A read-out, not a control —
 * no cursor change, no hover fill, no menu.
 *
 * After the branch, two opt-in suffixes (canvas `Feature - Branch status`):
 * the pull request's number, which is the row's one button, and the line
 * changes, another read-out. With neither, the row is exactly the one above.
 *
 * Last, the count of other trees running subagents work in (`Feature - Git
 * worktree` turn 2, 2e; spec 2026-10-07-live-working-tree-design § 5): "+3
 * worktrees" after the suffixes (form A), or — on the default branch in the
 * main checkout — "3 worktrees" alone after the path (form B). Another
 * read-out, its list one hover away. `lib/whereForm.ts` decides the form.
 */

type Mark = GitMark

/** The marks' drawn widths, which the width split has to pay for. */
const MARK_PX: Record<Mark, number> = { trunk: 8, fork: 10, tree: 13 }

/** Gaps either side of the mark: path to mark, mark to branch. */
const PATH_GAP_PX = 9
const MARK_GAP_PX = 5

/**
 * What the row spends on everything that is not the path and the branch: the
 * header's side padding, the icon group and the gaps between them (canvas
 * 1f's geometry). The fallback only, for a row nobody has measured: once the
 * header strip can fold (canvas 23c form 5) the icon group is two different
 * widths, and the split runs on the cell's measured width instead — which is
 * also how the path grows into what a fold gives back (23d).
 */
const ROW_CHROME_PX = 180

/**
 * How long the branch takes to fade out and back in when it changes. The
 * suffixes after it use the same fade (`Feature - Branch status` 1h), and the
 * strip waits it out before it re-judges the fold.
 */
export const BRANCH_FADE_MS = 130

/** 1h: the #PR's tooltip waits this long under the pointer; the lines' does not wait. */
const PR_TOOLTIP_DELAY_MS = 300

/** 2e: the worktree list's bubble — the Branch status shell, wider. */
const TREES_TOOLTIP_PX = 300

const MARK_INK = swatch('ink-900', 0.75)
/** A step above the path, so the branch does not read as another path segment. */
const BRANCH_INK = swatch('ink-500', 0.85)
const PATH_INK = swatch('ink-900', 0.7)
/** 76a: path and branch under the pointer — the #PR hover's ink. */
const HOT_INK = swatch('ink-100', 1)
/** 66c `panel()` `brInk` for "naming…" and "no worktree": `rgba(160,190,225,.55)`. */
const STAND_IN_INK = swatch('ink-900', 0.55)

const STROKE = 1.4

function TrunkMark() {
  return (
    <span aria-hidden className="relative block flex-none" style={{ width: 8, height: 12, color: MARK_INK }}>
      <span className="absolute rounded-[1px] bg-current" style={{ left: 3.3, top: 0, width: STROKE, height: 12 }} />
      <span className="absolute rounded-full bg-current" style={{ left: 1, top: 3, width: 6, height: 6 }} />
    </span>
  )
}

/** The fork mark: a feature branch. `ink` overrides the where row's mark ink (`currentColor` takes the line's). */
export function ForkMark({ ink = MARK_INK }: { ink?: string } = {}) {
  return (
    <span aria-hidden className="relative block flex-none" style={{ width: 10, height: 12, color: ink }}>
      <span className="absolute rounded-[1px] bg-current" style={{ left: 1, top: 0, width: STROKE, height: 12 }} />
      <span
        className="absolute box-border"
        style={{
          left: 1,
          top: 4.4,
          width: 6.8,
          height: 4.8,
          borderRight: `${STROKE}px solid currentColor`,
          borderBottom: `${STROKE}px solid currentColor`,
          borderBottomRightRadius: 5,
        }}
      />
      <span
        className="absolute box-border rounded-full"
        style={{ left: 5.1, top: 0, width: 4.6, height: 4.6, border: `${STROKE}px solid currentColor` }}
      />
    </span>
  )
}

function TreeMark() {
  return (
    <span aria-hidden className="relative block flex-none" style={{ width: 13, height: 13, color: MARK_INK }}>
      <span className="absolute rounded-[1px] bg-current" style={{ left: 5.8, top: 4.2, width: STROKE, height: 8.8 }} />
      <span
        className="absolute box-border rounded-full"
        style={{ left: 4.2, top: 0, width: 4.6, height: 4.6, border: `${STROKE}px solid currentColor` }}
      />
      <span
        className="absolute rounded-[1px] bg-current"
        style={{ left: 5.8, top: 3.6, width: STROKE, height: 4.6, transformOrigin: '50% 100%', transform: 'rotate(-48deg)' }}
      />
      <span
        className="absolute box-border rounded-full"
        style={{ left: 0.2, top: 2.6, width: 4.2, height: 4.2, border: `${STROKE}px solid currentColor` }}
      />
      <span
        className="absolute rounded-[1px] bg-current"
        style={{ left: 5.8, top: 6.4, width: STROKE, height: 4.4, transformOrigin: '50% 100%', transform: 'rotate(48deg)' }}
      />
      <span
        className="absolute box-border rounded-full"
        style={{ left: 8.6, top: 5.2, width: 4.2, height: 4.2, border: `${STROKE}px solid currentColor` }}
      />
    </span>
  )
}

const MARKS: Record<Mark, () => ReactElement> = { trunk: TrunkMark, fork: ForkMark, tree: TreeMark }

/** 2d/2k: where each mark sits in the list's 13 × 13 mark column. */
const LIST_MARK_OFFSET: Record<Mark, { left: number; top: number }> = {
  trunk: { left: 2.5, top: 0.5 },
  fork: { left: 1.5, top: 0.5 },
  tree: { left: 0, top: 0 },
}

function ListMark({ mark }: { mark: Mark }) {
  const Drawn = MARKS[mark]
  return (
    <span aria-hidden className="relative block" style={{ width: 13, height: 13 }}>
      <span className="absolute" style={LIST_MARK_OFFSET[mark]}>
        <Drawn />
      </span>
    </span>
  )
}

/**
 * 2d/2k: the trees running subagents work in — one block per tree (its mark
 * by its own git, the branch, the directory), then each subagent's task on
 * its own line behind a hanging "·", two lines at most. Text only: nothing
 * in it is a click target.
 */
function TreesTooltipContent({ form, trees }: { form: WhereForm; trees: readonly OtherTree[] }) {
  const list = treeList(trees)
  return (
    <span className="flex flex-col gap-[10px]">
      <span className="flex items-baseline gap-2 font-mono">
        <span className="fs-11 text-ink-100">{treesHeadText(form)}</span>
        <span className="flex-1" />
        <span className="fs-10 text-ink-900/60">running subagents</span>
      </span>
      <span className="flex flex-col gap-2">
        {list.rows.map((row) => (
          <span
            key={row.root}
            className="grid grid-cols-[13px_minmax(0,1fr)_auto] items-center gap-x-[7px] gap-y-0.5 whitespace-nowrap font-mono fs-11"
          >
            <ListMark mark={row.mark} />
            <span className="min-w-0 overflow-hidden text-ellipsis text-ink-100">{row.branch}</span>
            <span className="text-ink-900/60">{row.dir}</span>
            <span className="col-[2/4] flex flex-col gap-0.5 whitespace-normal">
              {row.agents.map((agent, i) => (
                <span
                  key={i}
                  className="grid grid-cols-[9px_minmax(0,1fr)] font-sans fs-12 leading-[1.4] text-ink-700/82"
                >
                  <span className="text-ink-900/50">·</span>
                  <span className="line-clamp-2">{agent}</span>
                </span>
              ))}
            </span>
          </span>
        ))}
      </span>
      {list.more > 0 && (
        <span className="border-t border-line/10 pt-2 font-mono fs-10.5 text-ink-900/60">
          {treesMoreText(list.more)}
        </span>
      )}
    </span>
  )
}

/** The count as the row draws it: the word, or the tree mark and the number (2e compact form). */
function CountReadout({ text, compact }: { text: string; compact: boolean }) {
  return (
    <>
      {compact && <TreeMark />}
      <span>{text}</span>
    </>
  )
}

/** 76b: the popup's label column — the PR tooltip's. */
const POPUP_LABEL = 'fs-9.5 tracking-[.14em] text-ink-900/60'
const POPUP_RULE = 'border-t border-line/10 pt-2'

/**
 * Canvas `Feature - Where row` 76b: the checkout named in words beside the
 * row's own mark, then everything the row cut, whole — the branch, the
 * absolute path, a worktree's main checkout — and whatever the fold moved in
 * (1h step 4 and 5: the lines, the worktree count). Its footer says what a
 * click does, or, after a copy, what was copied.
 */
function WherePopupContent({
  git,
  standIn,
  fullPath,
  lines,
  count,
  receipt,
  footer,
}: {
  git: GitLocation | null
  standIn: boolean
  fullPath: string
  lines?: BranchLines
  count?: string
  receipt: string | null
  footer: string | null
}) {
  const kind = checkoutKindOf(git, standIn)
  const mark = git ? markOf(git) : null
  const Drawn = mark ? MARKS[mark] : null
  const rule = <span className="block h-px bg-line/10" />
  return (
    <>
      {kind && (
        <span className="flex items-center gap-[7px]">
          {Drawn && <Drawn />}
          <span className="fs-12.5 font-bold text-ink-100">{kind.kind}</span>
          {kind.sub && <span className="fs-12 text-ink-900/70">{kind.sub}</span>}
        </span>
      )}
      {kind?.sentence && <span className="fs-12 leading-[1.45] text-ink-700/85 [text-wrap:pretty]">{kind.sentence}</span>}
      <span className="grid grid-cols-[52px_minmax(0,1fr)] items-baseline gap-x-2.5 gap-y-1.5 font-mono fs-11 leading-[1.45]">
        {git && !standIn && (
          <>
            <span className={POPUP_LABEL}>{git.detached ? 'COMMIT' : 'BRANCH'}</span>
            <span className="text-ink-100 [overflow-wrap:anywhere]">{git.ref}</span>
          </>
        )}
        {fullPath && (
          <>
            <span className={POPUP_LABEL}>PATH</span>
            <span className="text-ink-100 [overflow-wrap:anywhere]">{fullPath}</span>
          </>
        )}
        {git?.worktree && git.main && !standIn && (
          <>
            <span className={POPUP_LABEL}>MAIN</span>
            <span className="text-ink-500/80 [overflow-wrap:anywhere]">{git.main}</span>
          </>
        )}
      </span>
      {lines && git && rule}
      {lines && git && <LinesTooltipContent lines={lines} branch={git.ref} detached={git.detached} />}
      {count && <span className="font-mono fs-10.5 text-ink-900/60">{count}</span>}
      {receipt ? (
        <span className={`${POPUP_RULE} font-mono fs-10.5 text-ink-100`}>
          <span className="text-accent">✓</span> {receipt}
        </span>
      ) : (
        footer && <span className={`${POPUP_RULE} font-mono fs-10 text-ink-900/60`}>{footer}</span>
      )}
    </>
  )
}

/**
 * The editors installed on this Mac, asked once per page: they change only
 * when an app is installed. A failed ask is recorded and asked again next
 * time, rather than cached as "none".
 */
let editorsAsked: Promise<InstalledEditor[]> | null = null
function useInstalledEditors(enabled: boolean): InstalledEditor[] {
  const [editors, setEditors] = useState<InstalledEditor[]>([])
  useEffect(() => {
    if (!enabled) return
    let live = true
    const asked = (editorsAsked ??= installedEditors())
    asked.then(
      (found) => live && setEditors(found),
      (err: unknown) => {
        if (editorsAsked === asked) editorsAsked = null
        recordError(err, 'Could not list the installed editors')
      },
    )
    return () => {
      live = false
    }
  }, [enabled])
  return enabled ? editors : []
}

/** 76c: Copy branch name, or Copy commit on a detached HEAD. */
function copyBranchItem(git: GitLocation, onCopied: (receipt: string) => void): MenuEntry {
  const commit = git.detached
  return {
    key: 'copy-branch',
    label: commit ? 'Copy commit' : 'Copy branch name',
    icon: <CopyGlyph />,
    onSelect: () =>
      void copyToClipboard(git.ref).then((ok) => {
        if (ok) onCopied(commit ? 'Copied commit' : 'Copied branch name')
        else reportFailure('Could not copy the branch name to the clipboard')
      }),
  }
}

/** 76c: what the footer promises, from what the menu holds. */
function footerOf(editors: number, finder: boolean): string {
  const verbs = ['copy', ...(editors > 0 ? ['open'] : []), ...(finder ? ['show in Finder'] : [])]
  return `click or right-click · ${verbs.join(', ')}`
}

/** The whole reading, for the screen reader and for the hover title. */
function readingLabel(path: string, git: GitLocation | null): string {
  if (!git) return path
  const kind = git.worktree ? 'Worktree' : 'Main checkout'
  const what = git.detached ? `detached at ${git.ref}` : `branch ${git.ref}`
  return `${kind} · ${what} · ${path}`
}

function readingKey(git: GitLocation | null): string {
  return git ? [git.ref, git.detached, git.worktree, git.defaultBranch].join('|') : ''
}

/**
 * A value on screen that lags the one from the server by a fade: the old one
 * fades out, is swapped, and the new one fades in. `keyOf` is what is drawn —
 * a change that draws the same (a tooltip-only detail) is taken at once,
 * without a fade. Another session replaces the value outright.
 *
 * The fade in waits two frames after the swap, so a suffix that was absent is
 * painted once at 0 and has something to fade from.
 */
function useFaded<T>(value: T, keyOf: (v: T) => string, sessionId: string | null): { shown: T; opacity: number } {
  const [shown, setShown] = useState<T>(value)
  const [opacity, setOpacity] = useState(1)
  const session = useRef(sessionId)
  const fadingIn = useRef(false)
  const valueKey = keyOf(value)
  const shownKey = keyOf(shown)

  useEffect(() => {
    if (session.current !== sessionId) {
      session.current = sessionId
      fadingIn.current = false
      setShown(value)
      setOpacity(1)
      return
    }
    if (valueKey === shownKey) {
      if (value !== shown) setShown(value)
      return
    }
    setOpacity(0)
    const timer = setTimeout(() => {
      fadingIn.current = true
      setShown(value)
    }, BRANCH_FADE_MS)
    return () => clearTimeout(timer)
  }, [value, shown, valueKey, shownKey, sessionId])

  useEffect(() => {
    if (!fadingIn.current) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        fadingIn.current = false
        setOpacity(1)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [shown])

  return { shown, opacity }
}

const prKey = (pr: BranchPr | undefined) => (pr ? String(pr.number) : '')
const readingShownKey = (r: { git: GitLocation | null; hidden: boolean }) => (r.hidden ? 'hidden' : readingKey(r.git))
const markShownKey = (mark: Mark | null) => mark ?? ''
const pathShownKey = (path: string) => path
/** The number and the form fade; the list under it is taken at once, so an open bubble updates in place (2e). */
const countShownKey = (c: { form: WhereForm }) => (c.form.kind === 'plain' ? '' : `${c.form.kind}|${c.form.count}`)

const NO_TREES: readonly OtherTree[] = []

export function WhereLine({
  path,
  fullPath,
  git,
  sessionId,
  panelWidthPx,
  cellWidthPx,
  ref,
  pr,
  lines,
  linesMode = 'off',
  folded = false,
  onFoldReserve,
  otherTrees,
  standIn = false,
  local = false,
}: {
  /** Where the session works now, shortened — `shortenPath(workingDirOf(session))`. Fades when it changes (2f). */
  path: string
  /** The undisplayed whole of it, which only the screen reader gets. */
  fullPath: string
  git: GitLocation | null
  /** Switching sessions replaces the reading outright; only a branch switch fades. */
  sessionId: string | null
  /** The panel's current width — what the row has to divide up, less `ROW_CHROME_PX`. */
  panelWidthPx: number
  /**
   * This row's own width as laid out, when the owner measures it; it replaces
   * the estimate from `panelWidthPx`. The cell is `flex: 1`, so its width
   * never depends on the text split here — measuring it cannot loop.
   */
  cellWidthPx?: number
  /** The row's cell — the flex:1 box the header strip's fold watches (canvas 23d). */
  ref?: Ref<HTMLSpanElement>
  /** The branch's pull request, when the setting is on and there is one. */
  pr?: BranchPr
  /** The branch's line changes, when the setting is on. */
  lines?: BranchLines
  linesMode?: LinesMode
  /** Whether the header strip is folded now — the fold order's step 2. */
  folded?: boolean
  /**
   * What the strip's fold decision has to take off the cell's width for the
   * suffixes (`whereFoldReservePx`), reported once their fade has settled.
   */
  onFoldReserve?: (px: number) => void
  /** The trees running subagents work in, other than this one — the count and its list (2e). */
  otherTrees?: readonly OtherTree[]
  /**
   * `git.ref` is not a branch but what stands in for one while a worktree
   * launch has not started ("naming…", "no worktree"): italic and muted
   * (canvas 66c `panel()` `brStyle`, `brInk`).
   */
  standIn?: boolean
  /**
   * The session works on this Mac, so its folder can be opened in an editor
   * here or shown in Finder (76c: "a session on another Mac: just the two copy
   * rows").
   */
  local?: boolean
}) {
  const trees = otherTrees ?? NO_TREES
  const form = useMemo(() => whereFormOf(git, trees), [git, trees])
  const formB = form.kind === 'trees'

  // What is on screen lags the server by the length of the fade — the old
  // value fades out before the new one fades in. Each part fades on its own,
  // so only what changed moves: the path when the session changes trees, the
  // mark when it changes kind, the count when it changes number (2e, 2f).
  // Form B draws no reading, so a form change fades the reading out with it.
  const reading = useMemo(() => ({ git, hidden: formB }), [git, formB])
  const { shown: shownReading, opacity } = useFaded(reading, readingShownKey, sessionId)
  const { shown: shownMark, opacity: markOpacity } = useFaded(
    formB || !git ? null : markOf(git),
    markShownKey,
    sessionId,
  )
  const { shown: shownPath, opacity: pathOpacity } = useFaded(path, pathShownKey, sessionId)
  const counted = useMemo(() => ({ form, trees }), [form, trees])
  const { shown: shownCount, opacity: countOpacity } = useFaded(counted, countShownKey, sessionId)
  const linesKey = useCallback((l: BranchLines | undefined) => JSON.stringify(lineGroups(l, linesMode)), [linesMode])
  // Form B drops the suffixes with the branch (spec § 5).
  const { shown: shownPr, opacity: prOpacity } = useFaded(formB ? undefined : pr, prKey, sessionId)
  const { shown: shownLines, opacity: linesOpacity } = useFaded(formB ? undefined : lines, linesKey, sessionId)

  const shown = shownReading.hidden ? null : shownReading.git
  const shownForm = shownCount.form
  const count: WhereCount | null =
    shownForm.kind === 'plain' ? null : { full: treesCountText(shownForm), compact: treesCompactText(shownForm) }
  const markPx = shownMark && shown ? MARK_PX[shownMark] + PATH_GAP_PX + MARK_GAP_PX : 0
  // The fit counts characters at the design's width (`CHAR_PX`); a larger
  // text step widens every character, so the row is fitted into the cell as
  // if it were that much narrower (spec 2026-10-27-text-size-design). The
  // gaps and marks do not grow, so this errs towards cutting a little early.
  const textScale = useAppTextScale()
  const available =
    (cellWidthPx !== undefined && cellWidthPx > 0 ? cellWidthPx : panelWidthPx - ROW_CHROME_PX) / textScale
  const branch = shown?.ref ?? ''
  const prText = shownPr ? `#${shownPr.number}` : ''
  // Line changes belong to a working tree, so they need its reading to hang off.
  const groups = shown ? lineGroups(shownLines, linesMode) : []
  const rowInput = { path: shownPath, branch, markPx, pr: prText, lines: groups, count }
  // Form B, once its fade has swapped it in: the path and the count alone.
  const treesFit =
    shownReading.hidden && count ? fitTreesRow({ path: shownPath, cellPx: available, folded, count }) : null
  const fit = fitWhereRow({ ...rowInput, cellPx: available, folded })
  const reservePx =
    (count && treesFit ? treesFoldReservePx({ path: shownPath, count }) : whereFoldReservePx(rowInput)) * textScale
  useLayoutEffect(() => onFoldReserve?.(reservePx), [reservePx, onFoldReserve])

  const pathText = treesFit ? treesFit.path : fit.path
  const countMode: CountMode = treesFit ? treesFit.count : fit.count
  const Mark = shownMark && shown ? MARKS[shownMark] : null
  const countLabel = count ? treesAriaLabel(shownForm, shownCount.trees) : ''
  // The lines and the count are no control, so a screen reader hears them here (1h, 2e).
  const label =
    readingLabel(fullPath, shownReading.git) +
    (groups.length > 0 ? ` · ${linesReadout(groups)}` : '') +
    (countLabel ? ` · ${countLabel}` : '')
  // Steps 4 and 5: what left the row lives in the where-button's popup (76d).
  const linesMoved = !treesFit && fit.linesMoved && Boolean(shownLines)
  const countMoved = !treesFit && countMode === 'moved'

  // Bubbles stay inside the header row (1h: "clamped to the panel").
  const cell = useRef<HTMLSpanElement | null>(null)
  const setCell = useCallback(
    (el: HTMLSpanElement | null) => {
      cell.current = el
      if (typeof ref === 'function') ref(el)
      else if (ref) (ref as { current: HTMLSpanElement | null }).current = el
    },
    [ref],
  )
  const row = useCallback(() => cell.current?.parentElement ?? null, [])
  const fade = (value: number) => ({ opacity: value, transition: `opacity ${BRANCH_FADE_MS}ms ease` })

  // Path, mark and branch are one control (canvas `Feature - Where row` 76a):
  // one hover, one popup naming the checkout, one menu. `data-no-drag` on it:
  // in a detached window this row is the title bar (76e).
  const editors = useInstalledEditors(local)
  const finder = local && canShowInFolder()
  const pressable = !standIn && fullPath !== ''
  const popupCount =
    countMoved && count
      ? count.full
      : treesFit && count
        ? `${count.full} with running subagents`
        : undefined
  const popup = (receipt: string | null) => (
    <WherePopupContent
      git={shownReading.git}
      standIn={standIn}
      fullPath={fullPath}
      lines={linesMoved ? shownLines : undefined}
      count={popupCount}
      receipt={receipt}
      footer={pressable ? footerOf(editors.length, finder) : null}
    />
  )
  const menu = pressable
    ? (onCopied: (receipt: string) => void): MenuEntry[] => {
        const git = shownReading.git
        // The transcript path menu's groups (canvas `Feature - Path menu
        // glyphs` 1b), with the branch's copy added to the copies (76c).
        const groups = pathMenuGroups({ relative: false, editors, finder, mention: false })
        const out: MenuEntry[] = []
        for (const [i, group] of groups.entries()) {
          if (i > 0) out.push(MENU_SEPARATOR)
          for (const action of group) {
            switch (action.kind) {
              case 'copy':
                out.push({
                  key: 'copy-path',
                  label: 'Copy path',
                  icon: <CopyGlyph />,
                  onSelect: () => void copyPathOrReport(fullPath).then((ok) => ok && onCopied('Copied path')),
                })
                if (git) out.push(copyBranchItem(git, onCopied))
                break
              case 'editor':
                out.push({
                  key: `editor-${action.id}`,
                  label: `Open in ${action.name}`,
                  icon: <EditorGlyph />,
                  onSelect: () =>
                    void openInEditor(action.id, fullPath).catch((err: unknown) =>
                      reportFailure(
                        `Could not open the folder in ${action.name}${err instanceof Error ? `: ${err.message}` : ''}`,
                      ),
                    ),
                })
                break
              case 'finder':
                out.push({
                  key: 'show-in-finder',
                  label: 'Show in Finder',
                  icon: <FolderGlyph />,
                  onSelect: () => showInFolder(fullPath),
                })
                break
              case 'copy-relative':
              case 'mention':
                break
            }
          }
        }
        return out
      }
    : null

  const pathEl = (hot: boolean) => (
    <span
      className="min-w-0 overflow-hidden transition-colors duration-[120ms] ease-in-out"
      style={{ color: hot ? HOT_INK : PATH_INK, ...fade(pathOpacity) }}
    >
      {pathText}
    </span>
  )
  const readingEl = (hot: boolean) =>
    Mark ? (
      <span data-testid="git-reading" className="flex flex-none items-center" style={{ gap: MARK_GAP_PX }}>
        <span className="flex" style={fade(markOpacity)}>
          <Mark />
        </span>
        <span
          className={standIn ? 'italic' : 'transition-colors duration-[120ms] ease-in-out'}
          style={{ color: standIn ? STAND_IN_INK : hot ? HOT_INK : BRANCH_INK, ...fade(opacity) }}
        >
          {fit.branch}
        </span>
      </span>
    ) : null
  const whereButton = (withReading: boolean) => (
    // Keyed on the session: an open menu or a receipt belongs to the session
    // it was opened on, and must not carry over to the next one.
    <WhereButton key={sessionId ?? ''} popup={popup} menu={menu} label={label} clampWithin={row} gapPx={PATH_GAP_PX}>
      {(hot) => (
        <>
          {pathEl(hot)}
          {withReading && readingEl(hot)}
        </>
      )}
    </WhereButton>
  )

  // 2e: the count — a read-out like the lines, no fill, no cursor change, not
  // a tab stop; the list rises at once under the pointer.
  const countEl =
    count && (countMode === 'full' || countMode === 'compact') ? (
      <span className="flex flex-none" style={fade(countOpacity)}>
        <Tooltip
          variant="panel"
          widthPx={TREES_TOOLTIP_PX}
          clampWithin={row}
          content={<TreesTooltipContent form={shownForm} trees={shownCount.trees} />}
        >
          <span
            data-no-drag
            data-testid="where-trees"
            aria-label={countLabel}
            className="flex items-center"
            style={{ gap: COUNT_MARK_GAP_PX, color: PATH_INK }}
          >
            <CountReadout
              text={countMode === 'full' ? count.full : count.compact}
              compact={countMode === 'compact'}
            />
          </span>
        </Tooltip>
      </span>
    ) : null

  if (treesFit) {
    return (
      <span
        ref={setCell}
        className="flex min-w-0 flex-1 cursor-default items-center whitespace-nowrap font-mono fs-11"
        style={{ gap: PATH_GAP_PX }}
      >
        {whereButton(false)}
        {countEl}
      </span>
    )
  }

  return (
    <span
      ref={setCell}
      // No `overflow-hidden` here, however much it looks like it belongs: the
      // tooltip below hangs under the row, and a clip on this element cuts
      // away the whole bubble while the row goes on looking fine. The clip
      // lives on the path instead — the only part that can outgrow its share,
      // the reading being `flex-none` and sized to its own capped text.
      className="flex min-w-0 flex-1 cursor-default items-center whitespace-nowrap font-mono fs-11"
      style={{ gap: PATH_GAP_PX }}
    >
      {whereButton(true)}
      {/* The #PR: neutral in every state — state, review and checks are one
          hover away (1f, N1). A real button: the fill, the pointer and the
          focus ring say so, ⏎ opens it, and the tooltip rises on focus too.
          Its padding is cancelled by its margin, so the text keeps the suffix
          rhythm and the fill spills into the gaps (1h). The desktop shell
          routes a window.open to the system browser. */}
      {shownPr && (
        <span className="flex flex-none" style={fade(prOpacity)}>
          <Tooltip
            variant="panel"
            delayMs={PR_TOOLTIP_DELAY_MS}
            clampWithin={row}
            content={<PrTooltipContent pr={shownPr} />}
          >
            <button
              type="button"
              aria-label={prAriaLabel(shownPr)}
              onClick={() => window.open(shownPr.url, '_blank', 'noopener')}
              className="-mx-1 flex-none cursor-pointer rounded-[5px] px-1 py-0.5 font-mono fs-11 leading-[calc(14px*var(--text-scale,1))] text-ink-500/85 transition-colors duration-[120ms] ease-in-out hover:bg-line/9 hover:text-ink-100 focus-visible:text-ink-100 focus-visible:shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-accent)_70%,transparent)] focus-visible:outline-none"
            >
              {fit.pr}
            </button>
          </Tooltip>
        </span>
      )}
      {/* The line changes: a read-out — no fill, no cursor change, and the
          bubble opens at once (1f LINES · READ-OUT). */}
      {fit.lines.length > 0 && shownLines && shown && (
        <span className="flex flex-none" style={fade(linesOpacity)}>
          <Tooltip
            variant="panel"
            clampWithin={row}
            content={<LinesTooltipContent lines={shownLines} branch={shown.ref} detached={shown.detached} />}
          >
            <span data-no-drag data-testid="branch-lines" className="flex">
              <LineGroups groups={fit.lines} />
            </span>
          </Tooltip>
        </span>
      )}
      {/* The count of other trees: the row's last suffix (2e). */}
      {countEl}
    </span>
  )
}
