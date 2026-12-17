import { Fragment, createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { fileOpenHandlers, useLongPress } from '../lib/fileOpen'
import { sessionStateWord } from '../lib/orbitalCatalog'
import { findOrbitalMentions, mayHoldOrbitalMention, type KnownOrbital } from '../lib/orbitalMentions'
import { swatch } from '../lib/palette'
import { isPhone } from '../lib/platform'
import { sentMentionView, type SentMentionView, type SentMentionTip } from '../lib/sentMentions'
import { stateColor } from '../lib/stateStyle'
import { sessionStateKey, type ChatMessage } from '../lib/types'
import { useKnownOrbital, useMentionsServed, useOrbitalAsk } from '../lib/useOrbitalCatalog'
import { useOrbital } from '../store/store'
import { StateDot } from '../ui/StateDot'
import { FloatingTooltip } from '../ui/Tooltip'

/**
 * A `#` mention in a sent user turn (spec
 * 2026-12-16-orbital-mentions-in-the-composer-design § Colouring and
 * pressing, § Phone; canvas `Feature - Mention list` 79d right column, 79e
 * SENT). `rehypeSentTokens` marks the run and `MessageView`'s `span`
 * override draws it here; `sentMentionView` decides what it shows.
 *
 * ## What it resolves against
 *
 * `SentMentionsProvider`, once per transcript: the same sets the composer
 * resolves against (`useKnownOrbital`), asked for only while a user turn
 * in the transcript carries a mention, so a transcript without one reads no
 * sessions and fetches no profiles or models. Outside a provider nothing
 * resolves and every mention is plain ink; so too on the phone for a
 * session whose Mac does not serve mentions (`useMentionsServed`).
 *
 * ## The cut id and the copy
 *
 * The id is cut in the drawing, not in the text: the part past the cut
 * stays in the page as text of no size, and the ellipsis is generated
 * content. A selection over it copies what the page holds — the whole id,
 * without the ellipsis — because a copy takes text whatever its size and
 * never takes `::after` content. A box that clips the rest away does not
 * do: Chromium leaves clipped text out of a copy (checked in the built app).
 * No copy handler, so a copy through the text menu or ⌘C gets the same.
 */

/** 79d HOVER · 300 MS: how long the pointer rests before the underline and the tooltip. */
export const MENTION_HOVER_MS = 300

/** Whether any user turn in `messages` may carry a `#` mention. */
export function transcriptHasMentions(messages: readonly ChatMessage[]): boolean {
  return messages.some((m) => m.role === 'user' && typeof m.text === 'string' && mayHoldOrbitalMention(m.text))
}

const SentMentionsContext = createContext<KnownOrbital | null>(null)

/**
 * What the sent mentions of one transcript resolve against. Its own
 * component so that following the store's sessions re-renders it alone: its
 * children come in as a prop and stay the same elements, and `known` changes
 * only when the sets it holds do.
 */
export function SentMentionsProvider({
  sessionId,
  wanted,
  children,
}: {
  sessionId: string
  wanted: boolean
  children: ReactNode
}) {
  const key = useMemo(() => ({ session: sessionId }), [sessionId])
  const served = useMentionsServed(key)
  const on = wanted && served
  const known = useKnownOrbital(on, useOrbitalAsk(key, on))
  return <SentMentionsContext.Provider value={on ? known : null}>{children}</SentMentionsContext.Provider>
}

/** Opens the session a mention names: the phone's own navigation, else selection as from the sidebar (an ended one opens in history). */
function openSession(id: string) {
  const routed = fileOpenHandlers()?.openSession
  if (routed) routed(id)
  else void useOrbital.getState().select(id)
}

export function SentMention({ text }: { text: string }) {
  const mention = useMemo(() => findOrbitalMentions(text)[0] ?? null, [text])
  const known = useContext(SentMentionsContext)
  const sessionId = mention?.kind === 'session' ? (mention.id ?? null) : null
  // Primitives, so a mention redraws only when what it shows changes.
  const state = useOrbital((s) => {
    const session = sessionId ? s.sessions[sessionId] : undefined
    return session ? sessionStateKey(session) : null
  })
  const word = useOrbital((s) => {
    const session = sessionId ? s.sessions[sessionId] : undefined
    return session ? sessionStateWord(session) : null
  })
  const device = useOrbital((s) => (sessionId ? (s.sessions[sessionId]?.machine?.name ?? null) : null))
  const view = useMemo(
    () => (mention ? sentMentionView(mention, known, state && word ? { state, word, device } : null) : null),
    [mention, known, state, word, device],
  )
  // The run as written, should it ever not read back as one mention.
  if (!view) return <>{text}</>
  if (view.pressable && view.opens) return <PressableMention view={view} text={text} opens={view.opens} />
  return (
    <span className={view.tinted ? 'text-accent' : undefined}>
      {view.head}
      {view.id && <IdRuns id={view.id} tinted={view.tinted} titled />}
    </span>
  )
}

/**
 * The bracketed id, cut (79d THE ID IN THE TRANSCRIPT): half the tint, and
 * never broken across lines — the cut part would otherwise be a place to
 * break. `titled`: the whole id as its native tooltip, where nothing else
 * hovers over it; a pressable mention has its own row tooltip, and two at
 * once would stack.
 */
function IdRuns({ id, tinted, titled = false }: { id: NonNullable<SentMentionView['id']>; tinted: boolean; titled?: boolean }) {
  return (
    <span title={titled ? id.whole : undefined} className={tinted ? 'whitespace-nowrap text-accent/50' : 'whitespace-nowrap'}>
      {id.parts.map((part, i) =>
        'text' in part ? (
          <Fragment key={i}>{part.text}</Fragment>
        ) : (
          <Fragment key={i}>
            {part.shown}
            {/* Kept for the copy, drawn at no size, so it takes no room
                and the line's height does not change. */}
            <span data-id-cut style={{ fontSize: 0 }}>
              {part.cut}
            </span>
            <span aria-hidden className="after:content-['…']" />
          </Fragment>
        ),
      )}
    </span>
  )
}

function PressableMention({ view, text, opens }: { view: SentMentionView; text: string; opens: string }) {
  const ref = useRef<HTMLAnchorElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const [pressed, setPressed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // The phone: a long press copies the mention as written (79e), through the
  // same seam a path's long-press copies through, which is empty on the desktop.
  const phone = isPhone()
  const longPress = useLongPress(text)

  const stopHover = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setHovered(false)
  }
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  // The tooltip is placed where the mention was when it opened; once the
  // transcript (or anything) scrolls or the window resizes, the mention has
  // left that place, so the tooltip closes rather than float over the wrong line.
  useEffect(() => {
    if (!hovered) return
    const close = () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
      setHovered(false)
    }
    window.addEventListener('scroll', close, { capture: true, passive: true })
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', close, { capture: true })
      window.removeEventListener('resize', close)
    }
  }, [hovered])

  const open = (event: ReactMouseEvent | ReactKeyboardEvent) => {
    // A pickable turn takes a click on its row (pick mode, canvas 27a).
    event.stopPropagation()
    event.preventDefault()
    // A drag that selected text inside the mention is a selection, not a press.
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && ref.current && selection.containsNode(ref.current, true)) return
    stopHover()
    openSession(opens)
  }

  const rect = hovered ? ref.current?.getClientRects()[0] : undefined

  return (
    <>
      <a
        ref={ref}
        role="button"
        tabIndex={0}
        data-session-mention={opens}
        className={[
          'cursor-pointer rounded-[4px] text-accent box-decoration-clone',
          // 79d PRESSED: the .16 fill and a 2px ring of the same, outside
          // the box, so nothing moves.
          pressed ? 'bg-accent/16 shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-accent)_16%,transparent)]' : '',
          // 79e: a 44 px tall hit area on the phone, hung off the run so the
          // line keeps its height.
          phone ? "relative before:absolute before:inset-x-0 before:top-1/2 before:h-11 before:-translate-y-1/2 before:content-['']" : '',
        ].join(' ')}
        // Inline, because the bubble underlines and dots every `a` in it
        // with a more specific rule. 79d HOVER: the tint's underline at .6, 3px under.
        style={{
          textDecorationLine: hovered ? 'underline' : 'none',
          textDecorationStyle: 'solid',
          textDecorationColor: swatch('accent', 0.6),
          textUnderlineOffset: 3,
        }}
        onPointerEnter={(event: ReactPointerEvent) => {
          if (event.pointerType !== 'mouse') return
          if (timer.current) clearTimeout(timer.current)
          timer.current = setTimeout(() => setHovered(true), MENTION_HOVER_MS)
        }}
        onPointerLeave={() => {
          stopHover()
          setPressed(false)
          longPress.onPointerLeave?.()
        }}
        onPointerDown={(event) => {
          if (event.button === 0) setPressed(true)
          longPress.onPointerDown?.(event)
        }}
        onPointerMove={longPress.onPointerMove}
        onPointerUp={() => {
          setPressed(false)
          longPress.onPointerUp?.()
        }}
        onPointerCancel={() => {
          setPressed(false)
          longPress.onPointerCancel?.()
        }}
        onContextMenu={longPress.onContextMenu}
        onClickCapture={longPress.onClickCapture}
        onClick={open}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') open(event)
        }}
      >
        {view.head}
        {view.id && <IdRuns id={view.id} tinted />}
      </a>
      {rect && view.tip && <FloatingTooltip variant="row" rect={rect} content={<TipRow tip={view.tip} />} />}
    </>
  )
}

/** 79d HOVER: the state's ring and word in its colour, then the device and the press. */
function TipRow({ tip }: { tip: SentMentionTip }) {
  const color = stateColor(tip.state)
  return (
    <>
      <StateDot dot={{ shape: 'hollow', motion: 'steady' }} color={color} solidPx={9} hollowPx={9} ringPx={1.6} />
      <span style={{ color }}>{tip.word}</span>
      {tip.device ? `· on ${tip.device} · ${tip.action}` : `· ${tip.action}`}
    </>
  )
}
