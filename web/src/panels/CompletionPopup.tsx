import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Ref, RefObject } from 'react'
import { api } from '../lib/api'
import { completionKeyId } from '../lib/completionKey'
import { matchCommands } from '../lib/commandMatch'
import { formatBytes } from '../lib/format'
import { useEscapeLayer } from '../ui/escapeLayer'
import { usePopupPosition } from '../ui/usePopupPosition'
import { usePresence } from '../ui/usePresence'
import { EXITING } from '../ui/motion'
import type { CompletionContext } from '../lib/composerTokens'
import type { CommandSource, CompletionKey, FileCompletionEntry, SlashCommand } from '../lib/types'
import { scaledPx } from '../lib/textScale'
import { mentionList, type MentionEntry, type MentionList, type OrbitalCatalog } from '../lib/orbitalCatalog'
import type { OrbitalKind } from '../lib/orbitalMentions'
import { completionFilter, enterAccepts, keepShownOrder, selectionAfter } from '../lib/completionSelection'
import { useOrbitalCatalog, type OrbitalAsk } from '../lib/useOrbitalCatalog'
import { isPhone } from '../lib/platform'
import { mapTheme, useOrbital } from '../store/store'
import { MentionHeading, MentionRowContent, kindTrigger, mentionHeader } from './MentionRows'

/**
 * The composer's completion list (spec: 2026-09-20-composer-design §
 * Completion popup; canvas 9b). One shell for the three triggers: `/`
 * commands, `@` files and `#` mentions of what Orbital knows (canvas
 * `Feature - Mention list` 79b: "in the / and @ popups' shell"). The
 * mention rows and headings are drawn by `MentionRows`.
 *
 * Focus never leaves the field. The list is a `role="listbox"` of
 * `role="option"` rows wired to the field with `aria-activedescendant`, and
 * every key it owns arrives through the field: the composer offers each
 * keydown to `handleKeyDown` first and the popup answers whether it took it.
 * That is the only arrangement in which a completion list cannot steal the
 * caret, and it is why this is not built on `ui/Select` — that control's whole
 * contract is that focus sits on ITS trigger.
 */

/** 6 rows × 40px, then it scrolls (canvas 9b KEYBOARD, 9e METRICS). */
const VISIBLE_ROWS = 6
const ROW_HEIGHT_PX = 40
/** The mention list's cap: a long kind scrolls inside it (canvas `Feature - Mention list` 79b "#session:"). */
const MENTION_MAX_PX = 420
/** 8px between the well and the popup (canvas 9e: popup gap / placement). */
const POPUP_GAP = 8
/** Open .12s with a 4px rise, close .09s, opacity only (canvas 9e). */
const OPEN_MS = 120
const CLOSE_MS = 90
/**
 * Path probes are debounced per keystroke. 90ms is a judgement call — the
 * canvas only says "debounced": long enough that a burst of typing makes one
 * request, short enough that the list still feels like it is tracking the
 * field rather than catching up with it.
 */
const FILE_DEBOUNCE_MS = 90

/** Right-hand badge copy, verbatim from canvas 9b. */
export function sourceLabel(source: CommandSource, name: string): string {
  if (source.startsWith('plugin')) {
    // The server's scan names the plugin in the source (`plugin:<name>`).
    // Otherwise plugin commands are named `plugin:skill` (spec § Command
    // catalog), so the name can. Without either it stays generic rather than
    // inventing one.
    const bare = name.replace(/^\//, '')
    const plugin = source.startsWith('plugin:')
      ? source.slice('plugin:'.length)
      : bare.includes(':')
        ? bare.slice(0, bare.indexOf(':'))
        : null
    return plugin ? `plugin: ${plugin}` : 'plugin'
  }
  switch (source) {
    case 'project':
      return 'project .claude'
    case 'user':
      return 'user ~/.claude'
    default:
      return 'built-in'
  }
}

type Row =
  | {
      kind: 'command'
      /** Slug without its leading slash. */
      name: string
      description: string
      source: CommandSource
      insert: string
      keepOpen: false
    }
  | {
      kind: 'file'
      entry: FileCompletionEntry
      /** Directory part of the prefix these entries were read for ('' at the root). */
      dir: string
      insert: string
      keepOpen: boolean
    }
  | {
      kind: 'mention'
      entry: MentionEntry
      insert: string
      keepOpen: false
    }

/** The part of a keydown the list reads — the editor hands it a native one. */
export type CompletionKeyEvent = Pick<
  KeyboardEvent,
  'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey' | 'preventDefault'
>

export interface CompletionHandle {
  /** Offers one keydown to the popup; true when the popup consumed it. */
  handleKeyDown: (e: CompletionKeyEvent) => boolean
}

export interface CompletionPopupProps {
  /** The composer decides when the list is wanted; the popup animates itself out. */
  open: boolean
  /** The well — the popup matches its width and hangs off its edge (canvas 9e). */
  anchorRef: RefObject<HTMLElement | null>
  /** What is being completed at the caret. */
  context: CompletionContext
  /** Which session or directory the completions resolve against. */
  sessionKey: CompletionKey
  /** The catalog, fetched and cached by the composer (it needs it for the tint too). */
  commands: readonly SlashCommand[] | null
  /**
   * The profiles and models of the device the message runs on, asked by the
   * composer (`useOrbitalAsk`); the rest of the `#` list's catalog is read
   * here, and only while the list is open.
   */
  mentionAsk?: OrbitalAsk | null
  /** A fixed catalog in place of the stores' (the catalogue's stories). */
  catalog?: OrbitalCatalog
  /** Above on the panel floor, below in the dialog (canvas 9b / 9d). */
  placement: 'above' | 'below'
  /**
   * Extra clearance the popup keeps on the anchored side, for anything that
   * sits between it and the well — today the editor slot on the well's top
   * edge (canvas `Feature - IDE bridge` 20c: "the slot belongs to the well, so
   * the popup clears both"). Zero when nothing is there.
   */
  anchorInsetPx?: number
  /** `id` of the listbox, minted by the composer so it can point at it. */
  listboxId: string
  /** Replaces the typed fragment. `keepOpen` for a directory — the one case ⏎ does not close. */
  onAccept: (insert: string, keepOpen: boolean) => void
  /** Escape only. No match closes by rendering nothing, which is not the same thing. */
  onClose: () => void
  /** Keeps the field's `aria-activedescendant` pointing at the selected row. */
  onActiveDescendantChange: (id: string | null) => void
  ref?: Ref<CompletionHandle>
}

export function CompletionPopup({
  open,
  anchorRef,
  context,
  sessionKey,
  commands,
  mentionAsk = null,
  catalog: fixedCatalog,
  placement,
  anchorInsetPx = 0,
  listboxId,
  onAccept,
  onClose,
  onActiveDescendantChange,
  ref,
}: CompletionPopupProps) {
  const popupRef = useRef<HTMLDivElement | null>(null)
  const optionId = (index: number) => `${listboxId}-opt-${index}`
  const { kind, prefix } = context
  // A stable string for the effect deps — the key object is rebuilt on every
  // render by the mount above, and its identity means nothing.
  const keyId = completionKeyId(sessionKey)

  /**
   * The last settled answer for a path prefix, prefix included. Keeping the
   * prefix with the entries is what stops a row from being inserted against a
   * fragment it was never read for, and lets the list keep showing the
   * previous answer for the ~90ms a new one is in flight instead of blinking
   * through empty.
   */
  const [files, setFiles] = useState<{ prefix: string; entries: FileCompletionEntry[] } | null>(null)

  useEffect(() => {
    if (!open || kind !== 'file') return
    let cancelled = false
    const timer = setTimeout(() => {
      api
        .filesComplete(sessionKey, prefix)
        .then((entries) => {
          if (!cancelled) setFiles({ prefix, entries })
        })
        .catch(() => {
          // A failed probe is "nothing to offer", not an error surface: the
          // popup closes and the user keeps typing the path by hand.
          if (!cancelled) setFiles({ prefix, entries: [] })
        })
    }, FILE_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // `sessionKey` is covered by `keyId`; depending on the object would refire
    // every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind, prefix, keyId])

  // A closed popup, or one that switched kind, must not reopen onto the last
  // answer for a different fragment.
  useEffect(() => {
    if (!open || kind !== 'file') setFiles(null)
  }, [open, kind])

  const of = context.of ?? null
  const filter = completionFilter(context)
  const ownCatalog = useOrbitalCatalog(sessionKey, open && kind === 'mention' && !fixedCatalog, mentionAsk)
  const catalog = fixedCatalog ?? ownCatalog
  /**
   * Each section's rows in the order first shown under this filter, while
   * the list stays open: another session's activity reorders the catalog,
   * and rows must not jump under the pointer (`keepShownOrder`).
   */
  const shownOrder = useRef<{ filter: string; order: Map<OrbitalKind, string[]> } | null>(null)
  const mentions = useMemo<MentionList | null>(() => {
    if (kind !== 'mention') return null
    const list = mentionList(catalog, { kind: of, prefix })
    const before = shownOrder.current?.filter === filter ? shownOrder.current.order : null
    return {
      ...list,
      sections: list.sections.map((section) => ({
        ...section,
        entries: keepShownOrder(section.entries, mentionEntryId, before?.get(section.kind) ?? null),
      })),
    }
  }, [kind, catalog, of, prefix, filter])
  // 79c: Desk draws a session as its small card, Planets as its state ring.
  const desk = useOrbital((s) => mapTheme(s.settings) === 'desk')

  const rows = useMemo<Row[]>(() => {
    if (kind === 'mention') {
      return (mentions?.sections ?? []).flatMap((section) =>
        section.entries.map((entry) => ({ kind: 'mention' as const, entry, insert: entry.insert, keepOpen: false as const })),
      )
    }
    if (kind === 'command') {
      if (!commands) return []
      return matchCommands(commands, prefix).map((c) => ({
        kind: 'command' as const,
        name: c.name,
        description: c.description,
        source: c.source,
        insert: `/${c.name}`,
        keepOpen: false as const,
      }))
    }
    if (!files) return []
    const typedDir = files.prefix.slice(0, files.prefix.lastIndexOf('/') + 1)
    // Open editor tabs first, then directories, then files — a stable sort, so
    // the server's own order survives inside each group. That order is the
    // ranking for the open group (the active tab, then the editor's tab order,
    // spec 2026-09-23-ide-bridge-design § Open files) and alphabetical for the
    // other two (canvas 9b). No header, no divider, no second list: the rows
    // are simply higher (canvas `Feature - IDE bridge` 20c).
    const group = (e: FileCompletionEntry) => (e.open ? 0 : e.dir ? 1 : 2)
    return [...files.entries]
      .sort((a, b) => group(a) - group(b))
      .map((entry) => {
        // An open tab reached by its base name lives somewhere else in the
        // tree and carries its own path; every other row is where the typed
        // prefix points, exactly as it always was.
        const path = entry.path ?? typedDir + entry.name
        return {
          kind: 'file' as const,
          entry,
          dir: path.slice(0, path.lastIndexOf('/') + 1),
          insert: `@${path}${entry.dir ? '/' : ''}`,
          keepOpen: entry.dir,
        }
      })
  }, [kind, prefix, commands, files, mentions])

  const [selected, setSelected] = useState(0)
  /** The user moved through the list — an arrow key, the pointer over a row — since the filter last changed. */
  const [moved, setMoved] = useState(false)
  // A new filter is a new list, so the selection returns to the top (9e:
  // "rows swap instantly, and selection resets to row 0"). The same filter
  // with its rows reordered or grown keeps the selection on its row.
  const rowIds = rows.map(rowId)
  const rowsKey = rowIds.join('\u0000')
  const seenRows = useRef<{ filter: string; ids: string[] }>({ filter, ids: [] })
  useEffect(() => {
    const before = seenRows.current
    seenRows.current = { filter, ids: rowIds }
    setSelected((i) => selectionAfter({ ...before, selected: i }, { filter, ids: rowIds }))
    if (before.filter !== filter) setMoved(false)
    // `rowIds` is in `rowsKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsKey, filter])

  const hasRows = rows.length > 0
  const shown = open && hasRows

  // What `mentions` keeps its order by, from what was drawn; forgotten when the list closes.
  useEffect(() => {
    shownOrder.current =
      shown && mentions
        ? { filter, order: new Map(mentions.sections.map((s) => [s.kind, s.entries.map(mentionEntryId)])) }
        : null
  }, [shown, mentions, filter])
  const { mounted, state } = usePresence(shown, OPEN_MS, CLOSE_MS)

  // Innermost escape layer, and only while the list is actually on screen: a
  // popup with nothing in it must not eat the press that closes the panel
  // (canvas 9e "esc, twice").
  useEscapeLayer(shown, onClose)

  useEffect(() => {
    onActiveDescendantChange(shown ? optionId(selected) : null)
    // `optionId` is derived from `listboxId`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, selected, listboxId, onActiveDescendantChange])
  useEffect(() => () => onActiveDescendantChange(null), [onActiveDescendantChange])

  const isMention = kind === 'mention'
  // 79e: on the phone the list takes the space between the screen's header
  // and the composer, never covering the header.
  const phone = isPhone()
  const topBound = useCallback(
    () => anchorRef.current?.closest('main')?.querySelector(':scope > header')?.getBoundingClientRect().bottom ?? null,
    [anchorRef],
  )
  usePopupPosition(mounted, anchorRef, popupRef, {
    gap: POPUP_GAP + anchorInsetPx,
    prefer: placement,
    matchAnchorWidth: true,
    ...(isMention && !phone ? { maxHeight: MENTION_MAX_PX } : {}),
    ...(isMention && phone ? { topBound } : {}),
  })

  // Keeps the selected row in view. `auto`, never smooth (9e: "scrolling the
  // list to keep it visible is auto, never smooth"). jsdom has no
  // `scrollIntoView`, hence the optional call.
  useLayoutEffect(() => {
    if (!shown) return
    document.getElementById(optionId(selected))?.scrollIntoView?.({ block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, selected, listboxId])

  const accept = useCallback(
    (index: number) => {
      const row = rows[index]
      if (row) onAccept(row.insert, row.keepOpen)
    },
    [onAccept, rows],
  )

  useImperativeHandle(
    ref,
    () => ({
      handleKeyDown(e: CompletionKeyEvent) {
        if (!shown) return false
        // A chord is never the list's: ⌘⏎ is the dialog's launch, and ⇧⏎ is
        // the panel's newline. The list owns the bare keys only.
        if (e.metaKey || e.ctrlKey || e.altKey) return false
        const last = rows.length - 1
        switch (e.key) {
          case 'ArrowDown':
            e.preventDefault()
            setMoved(true)
            setSelected((i) => (i >= last ? 0 : i + 1))
            return true
          case 'ArrowUp':
            e.preventDefault()
            setMoved(true)
            setSelected((i) => (i <= 0 ? last : i - 1))
            return true
          case 'Enter':
            if (e.shiftKey) return false
            // A bare `#word` nobody moved through is prose: ⏎ is the composer's.
            if (!enterAccepts(context, moved)) return false
            e.preventDefault()
            accept(selected)
            return true
          case 'Tab':
            if (e.shiftKey) return false
            // Accept, and keep focus where it is — Tab out of a field with an
            // open list would leave the list pointing at nothing.
            e.preventDefault()
            accept(selected)
            return true
          default:
            return false
        }
      },
    }),
    [shown, rows.length, selected, accept, context, moved],
  )

  if (!mounted) return null

  const entering = state === 'entering'
  const exiting = state === 'exiting'
  const total = kind === 'command' ? (commands?.length ?? 0) : rows.length
  const header = mentions ? mentionHeader(mentions) : null
  const openCount = rows.reduce((n, row) => n + (row.kind === 'file' && row.entry.open ? 1 : 0), 0)
  const dirLabel = kind === 'file' && files ? files.prefix.slice(0, files.prefix.lastIndexOf('/') + 1) : ''

  // An offline device's age is read when the list renders; it is not kept ticking.
  const now = Date.now()
  let rowIndex = 0
  const renderRow = (row: Row, index: number) => {
    const isSelected = index === selected
    return (
      <div
        key={row.kind === 'mention' ? `${row.entry.kind}:${index}` : row.insert}
        id={optionId(index)}
        role="option"
        aria-selected={isSelected}
        data-selected={isSelected}
        data-mention-row={row.kind === 'mention' || undefined}
        // 9b rows: 40px minimum, 6px/12px padding, 10px gap. Selected
        // takes the .14 fill, a 2px accent rail inset on the left, and a ✓.
        // 79c's mention rows are 32px at 4px/12px, and the rail alone
        // marks the selected one.
        className={[
          'flex shrink-0 cursor-pointer items-center gap-2.5 px-3',
          row.kind === 'mention' ? 'min-h-8 py-1' : 'min-h-10 py-1.5',
          // 79c: an offline device's row at .6 — still pickable, the mention is still true.
          row.kind === 'mention' && row.entry.kind === 'device' && !row.entry.item.here && !row.entry.item.online
            ? 'opacity-60'
            : '',
          isSelected
            ? 'bg-line/14 shadow-[inset_2px_0_0_var(--color-accent)]'
            : '',
        ]
          .filter(Boolean)
          .join(' ')}
        // The list must never take focus off the field.
        onMouseDown={(e) => e.preventDefault()}
        // A pointer over the list is the user in it: ⏎ accepts from then on
        // (`enterAccepts`). A move, not an enter, so a list opening under a
        // resting pointer does not count.
        onPointerMove={moved ? undefined : () => setMoved(true)}
        // No hover preselect — it is out of scope (spec SCOPE), and the
        // click accepts the row it landed on rather than the selection,
        // so the pointer never needs to move the keyboard's place.
        onClick={() => accept(index)}
      >
        {row.kind === 'mention' ? (
          <MentionRowContent entry={row.entry} prefix={prefix} selected={isSelected} desk={desk} now={now} />
        ) : row.kind === 'command' ? (
          <>
            <div className="min-w-0 flex-1">
              <div
                className={`font-mono fs-12 ${isSelected ? 'text-ink-50' : 'text-ink-100'}`}
              >
                /{row.name}
              </div>
              {row.description && (
                <div
                  className={`fs-10.5 leading-[1.35] ${
                    isSelected ? 'text-ink-500/70' : 'text-ink-900/60'
                  }`}
                >
                  {row.description}
                </div>
              )}
            </div>
            <span
              className={`shrink-0 whitespace-nowrap font-mono fs-9 tracking-[0.1em] ${
                isSelected ? 'text-ink-700/60' : 'text-ink-900/60'
              }`}
            >
              {sourceLabel(row.source, row.name)}
            </span>
          </>
        ) : (
          <>
            {/* 9b marks: a folder (12×10, a thick top edge) or a file
                (12×12 square). `block`, because an inline span has no
                size (web/CLAUDE.md).

                "Open" is said in this same slot, the one that already
                tells a file from a folder: the square gets filled, the
                way a tab is a file that is IN something, and the active
                tab adds the editor slot's own caret bar so the glyph
                means "the cursor is here" in both places (canvas
                `Feature - IDE bridge` 20c). */}
            {row.entry.dir ? (
              <span
                aria-hidden
                className="block h-[10px] w-3 shrink-0 rounded-[2px] border border-t-[3px] border-ink-700/55"
              />
            ) : row.entry.open ? (
              <span
                aria-hidden
                className="relative block h-3 w-3 shrink-0 rounded-[2px] border border-ink-700/55"
              >
                <span className="absolute left-[2px] top-[2px] block h-[6px] w-[6px] rounded-[1px] bg-ink-700/70" />
                {row.entry.active && (
                  <span className="absolute right-[-3px] top-1/2 -mt-1 block h-2 w-[1.4px] rounded-[1px] bg-ink-700/70" />
                )}
              </span>
            ) : (
              <span
                aria-hidden
                className="block h-3 w-3 shrink-0 rounded-[2px] border border-ink-900/28"
              />
            )}
            <span
              className={`min-w-0 truncate font-mono fs-12 ${
                isSelected ? 'text-ink-50' : 'text-ink-100'
              }`}
            >
              {row.entry.name}
              {row.entry.dir && (
                <span data-dir-slash className="text-sky-soft">
                  /
                </span>
              )}
            </span>
            {row.dir && (
              <span className="shrink-0 font-mono fs-10.5 text-ink-900/50">
                {row.dir}
              </span>
            )}
            <span aria-hidden className="flex-1" />
            <span
              className={`shrink-0 whitespace-nowrap font-mono fs-9.5 tracking-[0.1em] ${
                isSelected ? 'text-ink-700/60' : 'text-ink-900/60'
              }`}
            >
              {row.entry.dir
                ? // 9b prints `DIR · 24 ITEMS`; the wire only carries a
                  // count when the server has one, and an invented
                  // number is worse than a bare mark.
                  row.entry.size !== undefined
                  ? `DIR · ${row.entry.size} ITEMS`
                  : 'DIR'
                : row.entry.open
                  ? // `OPEN` REPLACES the size — "a file you have open
                    // you don't need weighed" — and the active tab adds
                    // the caret's line (canvas 20c).
                    row.entry.line !== undefined
                    ? `OPEN · :${row.entry.line}`
                    : 'OPEN'
                  : formatBytes(row.entry.size ?? 0)}
            </span>
          </>
        )}
        {isSelected && row.kind !== 'mention' && (
          <span aria-hidden className="shrink-0 fs-11 text-accent">
            ✓
          </span>
        )}
      </div>
    )
  }

  return createPortal(
    <div
      ref={popupRef}
      data-completion-popup
      data-kind={kind}
      // Portalled out of the composer, so it names its own scope: the
      // composer's list reads at the transcript's size.
      data-text-scope="transcript"
      // Canvas 9b draws the popup literally: 10px radius, a flat
      // rgba(10,16,28,.96) fill, a .16 hairline and one soft drop shadow.
      // Portalled to <body> for the same reason ui/Select is — a filtered
      // ancestor becomes the containing block for fixed children, and the
      // panel clips its own overflow.
      className={[
        'orbital-no-drag fixed z-[60] flex flex-col overflow-hidden',
        'rounded-[10px] border border-line/16 bg-panel/96',
        'shadow-[0_26px_70px_color-mix(in_oklab,_var(--color-shadow)_60%,_transparent)]',
        // 9e: open .12s cubic-bezier(.2,.9,.25,1), opacity with a 4px rise;
        // close .09s ease, opacity only. One duration and one easing at a
        // time — two of either would resolve by stylesheet order (web/CLAUDE.md).
        'motion-safe:transition-[opacity,translate]',
        exiting
          ? 'opacity-0 translate-y-0 motion-safe:duration-[90ms] motion-safe:ease-[ease]'
          : 'motion-safe:duration-[120ms] motion-safe:ease-[cubic-bezier(.2,.9,.25,1)]',
        !exiting && entering ? 'opacity-0 translate-y-1' : '',
        !exiting && !entering ? 'opacity-100 translate-y-0' : '',
        exiting ? EXITING : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Header rail — 8px/12px over a .08 hairline, mono 9.5 tracked .14em (9b). */}
      <div
        data-popup-header
        className="flex shrink-0 items-center gap-2 border-b border-line/8 px-3 py-2 font-mono fs-9.5 tracking-[0.14em] text-ink-900/50"
      >
        {header ? (
          <>
            {header.label}
            <span aria-hidden className="flex-1" />
            {/* 79b: the aside is set tighter than the label. */}
            <span className="tracking-[0.06em]">{header.aside}</span>
          </>
        ) : (
          <>
            {kind === 'command' ? 'COMMANDS' : `FILES${dirLabel ? ` · ${dirLabel}` : ''}`}
            <span aria-hidden className="flex-1" />
            {/* "The head counts them" (canvas `Feature - IDE bridge` 20c); with no
                editor there is no count and the head is 9b byte for byte. */}
            {openCount > 0 ? `${openCount} OPEN · ` : ''}
            {rows.length} OF {total}
          </>
        )}
      </div>

      <div
        role="listbox"
        id={listboxId}
        aria-label="Completions"
        // 6 rows at 40px, then it scrolls (9b/9e). The rows grow with the
        // text step, so the cap does too: still six rows at every step.
        // The mention list scrolls inside the popup's own cap instead (79b),
        // its sections 2px under the header and 4px over the footer.
        style={isMention ? undefined : { maxHeight: scaledPx(VISIBLE_ROWS * ROW_HEIGHT_PX) }}
        className={[
          'flex min-h-0 flex-col overflow-y-auto overscroll-contain',
          isMention ? 'pb-1 pt-0.5' : '',
        ].join(' ')}
      >
        {mentions
          ? mentions.sections.map((section) => {
              const first = rowIndex
              rowIndex += section.entries.length
              return (
                <div key={section.kind} role="group" aria-label={section.kind} className="flex flex-col">
                  {/* 79b: a heading per section, except with one kind typed. */}
                  {mentions.mode !== 'kind' && (
                    <MentionHeading
                      section={section}
                      browse={mentions.mode === 'browse'}
                      onNarrow={(k) => onAccept(kindTrigger(k), true)}
                    />
                  )}
                  {section.entries.map((_, i) => renderRow(rows[first + i], first + i))}
                </div>
              )
            })
          : rows.map((row, index) => renderRow(row, index))}
      </div>


      {/* Footer rail — 7px/12px, mono 9.5 tracked .1em (9b/9e); the mention
          list draws it a step quieter, over a .06 rule at .45 (79b). The phone
          has no key line (79e, `mobile.css`). */}
      <div
        data-popup-footer
        className={[
          'flex shrink-0 items-center gap-2 border-t px-3 py-[7px] font-mono fs-9.5 tracking-[0.1em]',
          isMention ? 'border-line/6 text-ink-900/45' : 'border-line/8 text-ink-900/60',
        ].join(' ')}
      >
        ↑↓ MOVE · ⏎ OR TAB ACCEPT · ESC CLOSE
      </div>
    </div>,
    document.body,
  )
}

/** A mention row's identity across reorders and renames: a session or a device by its id, the rest by name. */
function mentionEntryId(entry: MentionEntry): string {
  switch (entry.kind) {
    case 'session':
      return `session:${entry.item.id}`
    case 'device':
      return `device:${entry.item.here ? '' : (entry.item.id ?? entry.item.name)}`
    default:
      return `${entry.kind}:${entry.label}`
  }
}

/** A row's identity, which the selection follows while the filter stays the same. */
function rowId(row: Row): string {
  return row.kind === 'mention' ? mentionEntryId(row.entry) : row.insert
}
