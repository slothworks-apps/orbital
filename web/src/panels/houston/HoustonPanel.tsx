import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { DICTATION_SETTING, parseDictationSettings } from '@orbital/shared/dictation'
import { parseHoustonSettings } from '@orbital/shared/houston'
import { Answer } from '../../houston/Answer'
import { HoustonGlyph } from '../../houston/glyphs'
import { TextLink } from '../../houston/parts'
import { useHoustonSpace } from '../../houston/space'
import {
  closeHouston, editAsked, forgetHouston, opensFresh, setHoustonText, stopThinking, submitHouston, toggleHouston, useHouston, type HoustonView,
} from '../../houston/store'
import { useHoustonMic } from '../../houston/useHoustonMic'
import { useCommand } from '../../lib/commands'
import { isTypingTarget } from '../../lib/keymap'
import { canOpenMicrophoneSettings, openMicrophoneSettings } from '../../lib/desktop'
import { dictationApi } from '../../lib/dictation/api'
import type { DictationPhase } from '../../lib/dictation/control'
import { useDictationStatus } from '../../lib/dictation/status'
import { formatElapsed } from '../../lib/format'
import { useViewportWidth } from '../../lib/useViewportWidth'
import { useMapInsets } from '../../map/shell/MapShell'
import { openSettingsSection, useOrbital } from '../../store/store'
import { Button, type ButtonProps } from '../../ui/Button'
import { useEscapeLayer } from '../../ui/escapeLayer'
import { usePresence } from '../../ui/usePresence'
import { AgainGlyph, MicGlyph } from '../dictation/DictationControl'
import { LevelWave } from '../dictation/LevelWave'
import { micInUse, type DictationBackend } from '../dictation/useDictationCore'
import { installDesktopHouston } from './desktopPlatform'

/**
 * Houston in the main window (`Feature - Houston` 88a–88f; spec
 * 2026-12-30-command-orbital-in-words-design): the field at the top of the
 * map, between the sidebar and the session panel, with one answer under it.
 */

/** 88b's card. */
const WIDTH_PX = 592
/** 88b: under the top edge of the map. */
const TOP_PX = 16
/** The least it keeps from the sidebar and the session: the same as from the top, no artboard says. */
const SIDE_PX = 16
/** 88j: it drops in; it goes the same way, a little quicker. */
const ENTER_MS = 180
const EXIT_MS = 140
const EASE = 'cubic-bezier(.2,.8,.2,1)'

installDesktopHouston()

export function HoustonPanel() {
  const open = useHouston((s) => s.open)
  const noDialog = useOrbital((s) => s.ui.dialog === null)
  useCommand('global.houston', toggleHouston, noDialog)
  // The switch in Labs went off, and this went with it: nothing of it stays.
  useEffect(() => forgetHouston, [])
  const presence = usePresence(open, ENTER_MS, EXIT_MS)
  return presence.mounted ? <Card shown={presence.state === 'entered'} open={open} /> : null
}

const BACKEND: DictationBackend = {
  transcribe: (wav) => dictationApi.transcribe(wav, { command: true }),
  warm: () => void dictationApi.warm(),
}

const DICTATION_KEYS = Object.values(DICTATION_SETTING)

function Card({ shown, open }: { shown: boolean; open: boolean }) {
  const { insets } = useMapInsets()
  const viewportWidth = useViewportWidth()
  const resizing = useOrbital((s) => s.ui.resizingPanel ?? false)
  const view = useHouston((s) => s.view)
  const asked = useHouston((s) => s.asked)
  const text = useHouston((s) => s.text)

  const raw = useOrbital(useShallow((s) => DICTATION_KEYS.map((key) => s.settings[key])))
  const dictation = useMemo(() => parseDictationSettings(Object.fromEntries(DICTATION_KEYS.map((key, i) => [key, raw[i]]))), [raw])
  const status = useDictationStatus(dictation.enabled)
  // 88c: without a transcriber there is no mic at all, grey or otherwise.
  const speaks = dictation.enabled && status !== null && status.available && status.enabled && status.ready
  /** Orbital was left during this take: its words wait in the field for Run, as on the phone. */
  const wentAway = useRef(false)
  const mic = useHoustonMic({
    shown: speaks && open,
    endOnPauseMs: dictation.endsWith === 'pause' ? dictation.pauseMs : null,
    backend: BACKEND,
    startsItself: () => !wentAway.current,
  })
  const { phase } = mic.state
  const waving = phase === 'listening' || phase === 'transcribing'

  const { dispatch } = mic

  // Once per opening. The mic's status may come a moment later, and by then something may be typed.
  const listensOnOpen = useOrbital((s) => parseHoustonSettings(s.settings).listensOnOpen)
  const begun = useRef(false)
  useEffect(() => {
    if (!open) return
    return () => {
      begun.current = false
    }
  }, [open])
  useEffect(() => {
    if (!open || !speaks || begun.current) return
    begun.current = true
    if (listensOnOpen && opensFresh(useHouston.getState()) && !micInUse()) dispatch({ type: 'press', ready: true })
  }, [open, speaks, listensOnOpen, dispatch])

  // The text is hidden while it listens. Typing or pasting means it after all: the take goes, and the key lands in the text.
  const field = useRef<HTMLTextAreaElement>(null)
  const listening = phase === 'listening'
  const { seconds } = mic
  useEffect(() => {
    if (listening) wentAway.current = false
  }, [listening])
  // Looked at each second it records, not on blur: the system's own question about the microphone takes the focus too.
  useEffect(() => {
    if (!listening || seconds === 0 || document.hasFocus()) return
    wentAway.current = true
    dispatch({ type: 'left' })
  }, [listening, seconds, dispatch])
  useEffect(() => {
    if (!open || !listening) return
    const onKey = (e: KeyboardEvent) => {
      const types = (e.key.length === 1 && e.key !== ' ') || e.key === 'Dead'
      const modified = e.metaKey || e.ctrlKey
      const pastes = modified && e.key.toLowerCase() === 'v'
      if (!(modified ? pastes : types) || e.defaultPrevented || isTypingTarget(e.target)) return
      // Before the key's own default, so it is typed into the field.
      flushSync(() => dispatch({ type: 'reset' }))
      field.current?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, listening, dispatch])

  // While it listens too: closing throws the recording away.
  useEscapeLayer(open, closeHouston)

  // A press anywhere else closes it. React hears presses in the menus its
  // fields portal to the body too, which are inside for it and not for the DOM.
  const inside = useRef(false)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const was = inside.current
      inside.current = false
      const onButton = e.target instanceof Element && e.target.closest('[data-houston-button]') !== null
      if (!was && !onButton) closeHouston()
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = card.current
    if (!node || !open) return
    const tell = () => useHoustonSpace.setState({ bottomPx: TOP_PX + node.offsetHeight })
    tell()
    const watch = new ResizeObserver(tell)
    watch.observe(node)
    return () => {
      watch.disconnect()
      useHoustonSpace.setState({ bottomPx: 0 })
    }
  }, [open])

  // In the strip of map there is; where that is narrower than the card, over the sidebar, never over the session.
  const needed = WIDTH_PX + 2 * SIDE_PX
  const left = Math.max(0, Math.min(insets.left, viewportWidth - insets.right - needed))
  return (
    <div
      className={[
        'pointer-events-none absolute z-20 flex justify-center px-4',
        resizing ? '' : 'transition-[left,right] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none',
      ].join(' ')}
      style={{ left, right: insets.right, top: TOP_PX }}
    >
      <div
        ref={card}
        role="dialog"
        aria-label="Houston"
        onPointerDownCapture={() => {
          inside.current = true
        }}
        className="orbital-no-drag pointer-events-auto flex max-h-[calc(100vh-32px)] min-w-0 flex-col rounded-2xl border border-accent/42 bg-panel-solid font-sans text-ink-100 shadow-[0_30px_80px_color-mix(in_oklab,var(--color-shadow)_55%,transparent),inset_0_1px_0_color-mix(in_oklab,var(--color-highlight)_6%,transparent),0_0_40px_color-mix(in_oklab,var(--color-accent)_10%,transparent)] motion-reduce:!transition-none"
        style={{
          width: WIDTH_PX,
          opacity: shown ? 1 : 0,
          transform: shown ? 'none' : 'translateY(-6px)',
          transition: `opacity ${open ? ENTER_MS : EXIT_MS}ms ${EASE}, transform ${open ? ENTER_MS : EXIT_MS}ms ${EASE}`,
        }}
      >
        {asked && (
          <div className="flex flex-none items-start gap-3 border-b border-line/10 py-2.5 pl-12 pr-[18px]">
            <span className="line-clamp-3 min-w-0 flex-1 fs-13 leading-normal text-ink-600/88">{asked}</span>
            <TextLink onClick={editAsked}>Edit</TextLink>
          </div>
        )}
        <div className="flex flex-none items-start gap-3 py-3 pl-[18px] pr-3">
          <span className="grid h-8 flex-none place-items-center text-accent">
            <HoustonGlyph />
          </span>
          {waving && <LevelWave phase={phase} level={mic.level} className="h-8 min-w-0 flex-1" />}
          <CommandField field={field} hidden={waving} view={view} speaks={speaks} />
          <Controls mic={mic} phase={phase} speaks={speaks} view={view} text={text} />
        </div>
        <Foot view={view} text={text} phase={phase} retry={() => {
          wentAway.current = false
          mic.dispatch({ type: 'retry' })
        }} />
        {view.kind !== 'empty' && view.kind !== 'thinking' && (
          <div aria-live="polite" className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain border-t border-line/12 px-[18px] pb-4 pt-3.5">
            <Answer />
          </div>
        )}
      </div>
    </div>
  )
}

function placeholder(view: HoustonView, speaks: boolean): string {
  const say = speaks ? 'say' : 'type'
  if (view.kind === 'question' && view.expects === 'project') return 'Name or folder'
  if (view.kind === 'failed' || (view.kind === 'question' && view.options.length > 0)) return `Pick one, or ${say} something else`
  if (view.kind === 'question') return speaks ? 'Say or type your answer' : 'Type your answer'
  return speaks ? 'Say or type what you want' : 'Type what you want'
}

/** The text: up to four lines, then it scrolls. A finished command stays selected, so typing replaces it (88d). */
function CommandField({ field: ref, hidden, view, speaks }: { field: RefObject<HTMLTextAreaElement | null>; hidden: boolean; view: HoustonView; speaks: boolean }) {
  const text = useHouston((s) => s.text)
  const { kind } = view
  useEffect(() => {
    const field = ref.current
    if (!field || hidden || kind === 'thinking') return
    // A form's own field keeps the caret once it is there.
    if (field.closest('[role=dialog]')?.contains(document.activeElement) && document.activeElement !== field && kind !== 'done') return
    field.focus({ preventScroll: true })
    if (kind === 'done' || kind === 'none' || kind === 'problem') field.select()
  }, [ref, kind, hidden])
  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label="Houston"
      value={text}
      placeholder={placeholder(view, speaks)}
      spellCheck={false}
      onChange={(e) => setHoustonText(e.target.value)}
      // Into the text being understood: it is the user's again (88c 3).
      onPointerDown={() => stopThinking()}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
        e.preventDefault()
        void submitHouston()
      }}
      className={`${hidden ? 'hidden' : 'block'} max-h-[calc(6em+8px)] min-w-0 flex-1 resize-none overflow-y-auto border-0 bg-transparent px-0 py-1 fs-16 font-medium leading-normal text-ink-100 caret-accent outline-none [field-sizing:content] placeholder:text-ink-900/85`}
    />
  )
}

/** A button of the field; the caret stays in the text. */
function FieldButton(props: Omit<ButtonProps, 'className'>) {
  return <Button variant="field" size="command-field" onMouseDown={(e) => e.preventDefault()} {...props} />
}

const Status = ({ children }: { children: ReactNode }) => (
  <span role="status" className="flex-none font-mono fs-10.5 text-ink-500/85">{children}</span>
)

function Controls({ mic, phase, speaks, view, text }: {
  mic: ReturnType<typeof useHoustonMic>
  phase: DictationPhase
  speaks: boolean
  view: HoustonView
  text: string
}) {
  const row = 'flex h-8 flex-none items-center gap-2'
  const press = () => mic.dispatch({ type: 'press', ready: true })
  if (phase === 'listening') {
    return (
      <div className={row}>
        <Status>listening {formatElapsed(mic.seconds * 1000)}</Status>
        <FieldButton onClick={() => mic.dispatch({ type: 'again' })}>
          <AgainGlyph />
          Record again
        </FieldButton>
        <FieldButton variant="field-lit" aria-label="Done" onClick={press}>
          <MicGlyph />
          <span className="text-ink-100">Done</span>
        </FieldButton>
      </div>
    )
  }
  if (phase === 'transcribing') {
    return (
      <div className={row}>
        <Status>transcribing…</Status>
        <FieldButton size="command-field-icon" disabled aria-label="Speak">
          <MicGlyph />
        </FieldButton>
      </div>
    )
  }
  if (view.kind === 'thinking') {
    return (
      <div className={row}>
        <Status>understanding…</Status>
        <FieldButton onClick={stopThinking}>Stop</FieldButton>
      </div>
    )
  }
  const busy = view.kind === 'running'
  return (
    <div className={row}>
      {speaks && (
        <FieldButton size="command-field-icon" aria-label="Speak" title="Speak" disabled={busy} onClick={press}>
          <MicGlyph />
        </FieldButton>
      )}
      <FieldButton variant="field-run" disabled={busy || !text.trim()} onClick={() => void submitHouston()}>
        Run
        <span aria-hidden className="font-mono fs-11 font-medium">⏎</span>
      </FieldButton>
    </div>
  )
}

/** The row under the field: one example while it is empty (88c 1), or what became of a recording. */
function Foot({ view, text, phase, retry }: { view: HoustonView; text: string; phase: DictationPhase; retry: () => void }) {
  const said = recordingWords(phase, retry)
  if (!said && !(view.kind === 'empty' && !text && phase === 'idle')) return null
  return (
    <div className="flex flex-none items-center gap-3 border-t border-line/10 py-[9px] pl-12 pr-[18px]">
      <span role={said ? 'status' : undefined} className="min-w-0 flex-1 truncate fs-12.5 text-ink-900/85">
        {said ?? 'For example: start a session in relay and tag it infra'}
      </span>
      {!said && <span className="flex-none font-mono fs-10.5 text-ink-900/85">esc</span>}
    </div>
  )
}

/** The composer's words for the same moments (83c). */
function recordingWords(phase: DictationPhase, retry: () => void): ReactNode {
  switch (phase) {
    case 'nothing':
      return 'Heard nothing.'
    case 'failed':
      return <>Couldn’t transcribe it. <TextLink onClick={retry}>Try again</TextLink></>
    case 'denied':
      return (
        <>
          The microphone isn’t allowed.{' '}
          {canOpenMicrophoneSettings() && <TextLink onClick={openMicrophoneSettings}>System Settings ↗</TextLink>}
        </>
      )
    case 'nomodel':
      return <>No speech model on this Mac. <TextLink onClick={() => openSettingsSection('dictation')}>Settings ↗</TextLink></>
    default:
      return null
  }
}
