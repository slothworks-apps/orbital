import { useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { DICTATION_SETTING } from '@orbital/shared/dictation'
import { Answer } from '../../houston/Answer'
import { HoustonGlyph } from '../../houston/glyphs'
import { TextLink, TouchContext } from '../../houston/parts'
import {
  closeHouston, editAsked, forgetHouston, houstonWaits, setHoustonText, stopThinking, submitHouston, useHouston, type HoustonView,
} from '../../houston/store'
import { useHoustonMic } from '../../houston/useHoustonMic'
import { dictationApi } from '../../lib/dictation/api'
import { houstonEnabled } from '../../lib/experimental'
import { formatElapsed } from '../../lib/format'
import { LevelWave } from '../../panels/dictation/LevelWave'
import type { DictationBackend } from '../../panels/dictation/useDictationCore'
import { useOrbital } from '../../store/store'
import { phoneAnswer, phoneMic } from '../dictation/gate'
import { micTap } from '../dictation/haptics'
import { AgainGlyph, MicGlyph } from '../dictation/PhoneDictation'
import { loadPhoneDictationSettings, usePhoneDictationSettings } from '../dictation/settings'
import { useMachineDictationStatus } from '../dictation/status'
import { deniedLine, shellRecords } from '../dictation/usePhoneDictation'
import { useMobile } from '../state'
import { clientRef } from '../transport/clientRef'
import { BottomSheet, SheetPresence } from '../ui'
import { defaultSupports } from '../version'
import { HoustonDisc } from './HoustonDisc'
import { installPhoneHouston } from './phonePlatform'

/**
 * Houston on the phone (`Feature - Houston` 88g; spec
 * 2026-12-30-command-orbital-in-words-design § Phone): a sheet that listens
 * as it opens, its Done where the button that opened it was, the answer
 * above the field and never under the thumb that is on the mic.
 */

installPhoneHouston()

/** Whether speaking works, asked of the Mac that answers Houston; null until that Mac said. */
function useSpeaks(on: boolean): boolean | null {
  const enabled = useOrbital((s) => s.settings[DICTATION_SETTING.enabled] === 'true')
  const macVersion = useMobile((s) => s.macVersion)
  const serves = defaultSupports('dictation', macVersion)
  const shell = shellRecords()
  const asks = on && enabled && serves && shell
  const status = useMachineDictationStatus(null, asks)
  if (!asks) return false
  if (status === null) return null
  // Only a mic that works is drawn. A recording kept for a session does not stop this one: nothing is kept here.
  return phoneMic({ enabled, serves, shell, status, device: null, kept: null, sessionId: null }).kind === 'ready'
}

export function PhoneHouston() {
  const on = useOrbital((s) => houstonEnabled(s.settings))
  const open = useHouston((s) => s.open)
  // Read before the sheet opens, so it can listen at once.
  const speaks = useSpeaks(on)
  useEffect(() => {
    if (!on) forgetHouston()
  }, [on])
  return <SheetPresence>{on && open && <Sheet speaks={speaks} />}</SheetPresence>
}

const BACKEND: DictationBackend = {
  async transcribe(wav) {
    try {
      return phoneAnswer(await clientRef.putDictation(new Uint8Array(await wav.arrayBuffer()), { machine: null, command: true }))
    } catch {
      return { kind: 'failed' }
    }
  },
  warm: () => void dictationApi.warm(null),
}

const EXAMPLES = ['start a session in relay and tag it infra', 'tell Push queue to rebase on main', 'end the sessions that are done']

function placeholder(view: HoustonView, speaks: boolean): string {
  if (view.kind === 'question' && view.expects === 'project') return 'Name or folder'
  if (view.kind === 'question' || view.kind === 'failed') return speaks ? 'Or say something else' : 'Or type something else'
  return speaks ? 'Say or type what you want' : 'Type what you want'
}

function Sheet({ speaks: known }: { speaks: boolean | null }) {
  const speaks = known === true
  const open = useHouston((s) => s.open)
  const view = useHouston((s) => s.view)
  const asked = useHouston((s) => s.asked)
  const text = useHouston((s) => s.text)
  const sent = useHouston((s) => s.sent)
  const settings = usePhoneDictationSettings()
  useEffect(() => void loadPhoneDictationSettings(), [])

  /** The app was left during this take: its words wait in the field. */
  const left = useRef(false)
  const mic = useHoustonMic({
    shown: speaks && open,
    endOnPauseMs: settings.endsWith === 'pause' ? settings.pauseMs : null,
    backend: BACKEND,
    startsItself: () => !left.current,
    onMic: micTap,
  })
  const { dispatch } = mic
  const { phase } = mic.state
  const waving = phase === 'listening' || phase === 'transcribing'
  useEffect(() => {
    if (!waving) return
    const onHidden = () => {
      if (document.visibilityState !== 'hidden') return
      left.current = true
      dispatch({ type: 'left' })
    }
    document.addEventListener('visibilitychange', onHidden)
    return () => document.removeEventListener('visibilitychange', onHidden)
  }, [waving, dispatch])

  const field = useRef<HTMLTextAreaElement>(null)
  const [keyboard, setKeyboard] = useState(false)
  const listen = () => {
    left.current = false
    dispatch({ type: 'press', ready: true })
  }

  // One tap opens it and it listens; without speech the keyboard comes up. Not over what waits, nor over a draft.
  const begun = useRef(false)
  useEffect(() => {
    if (begun.current || known === null) return
    begun.current = true
    const now = useHouston.getState()
    if (houstonWaits(now.view) || now.text.trim() || document.activeElement === field.current) return
    if (known) {
      left.current = false
      dispatch({ type: 'press', ready: true })
    } else field.current?.focus()
  }, [known, dispatch])

  const typeInstead = () => {
    // In the same tap, or iOS keeps the keyboard down.
    flushSync(() => dispatch({ type: 'reset' }))
    field.current?.focus()
  }

  // Done: the finished command is gone from the field, and the next one starts empty (88g 4).
  const shownText = view.kind === 'done' ? '' : text
  const unsent = shownText.trim() !== '' && shownText.trim() !== sent
  const thinking = view.kind === 'thinking'
  const running = view.kind === 'running'
  const typing = !thinking && (keyboard || !speaks || unsent)
  const answered = view.kind !== 'empty' && view.kind !== 'thinking'
  const note = recordingNote(phase, () => {
    left.current = false
    dispatch({ type: 'retry' })
  })
  const run = () => {
    field.current?.blur()
    void submitHouston()
  }

  return (
    <TouchContext.Provider value>
      <BottomSheet label="Houston" variant="houston" swipeToDismiss onDismiss={closeHouston}>
        <div className="flex h-[46px] flex-none items-center gap-[9px] pb-1.5 pl-[18px] pr-1.5 pt-1">
          <span className="text-accent"><HoustonGlyph size={18} /></span>
          <span className="flex-1 fs-14 font-semibold">Houston</span>
          <button type="button" aria-label="Close" onClick={closeHouston} className="grid h-11 w-[46px] flex-none place-items-center border-0 bg-transparent p-0 fs-20 text-ink-500/85">
            ×
          </button>
        </div>
        <div className="flex min-h-0 flex-col gap-3.5 px-3.5 pt-1">
          {asked && (
            <div className="flex flex-none items-start gap-3 border-b border-line/10 px-1 pb-3">
              <span className="line-clamp-3 min-w-0 flex-1 fs-13.5 leading-normal text-ink-600/88">{asked}</span>
              <TextLink onClick={editAsked}>Edit</TextLink>
            </div>
          )}
          {answered && (
            <div aria-live="polite" data-sheet-scroll className="flex min-h-0 flex-col gap-3.5 overflow-y-auto overscroll-contain">
              <Answer />
            </div>
          )}
          {view.kind === 'empty' && !waving && !typing && !note && (
            <div className="fs-13.5 leading-[1.75] text-ink-600/88">
              <div className="text-ink-900/85">For example</div>
              {EXAMPLES.map((example) => <div key={example}>{example}</div>)}
            </div>
          )}
          {note && !waving && <div role="status" className="fs-13.5 leading-normal text-ink-600/88">{note}</div>}

          {waving && (
            <div className="flex flex-none flex-col">
              {phase === 'listening' && (
                <button type="button" onClick={typeInstead} className="h-11 self-start border-0 bg-transparent px-1 py-0 fs-14.5 font-semibold text-sky">
                  Type instead
                </button>
              )}
              <div className="h-13 px-2.5 pb-1.5 pt-2">
                <LevelWave phase={phase} level={mic.level} className="h-full w-full" />
              </div>
            </div>
          )}
          {waving ? (
            <div className="flex h-16 flex-none items-center gap-3">
              <div role="status" className={`flex flex-col pl-1 ${phase === 'listening' ? 'flex-none' : 'flex-1'}`}>
                <span className="fs-14.5 font-semibold">{phase === 'listening' ? 'Listening' : 'Transcribing'}</span>
                {phase === 'listening' && <span className="font-mono fs-13 text-ink-500/85">{formatElapsed(mic.seconds * 1000)}</span>}
              </div>
              {phase === 'listening' && (
                <WideButton onClick={() => dispatch({ type: 'again' })}>
                  <AgainGlyph />
                  Record again
                </WideButton>
              )}
              <HoustonDisc label={phase === 'listening' ? 'Done' : 'Transcribing'} lit={phase === 'listening'} disabled={phase !== 'listening'} onClick={() => dispatch({ type: 'press', ready: true })}>
                <MicGlyph size="big" />
              </HoustonDisc>
            </div>
          ) : (
            // One field through every state, so a tap into it keeps the keyboard it brought up.
            <div className={`flex flex-none ${typing || thinking ? 'flex-col gap-3' : 'items-end gap-3'}`}>
              <label className={`box-border flex min-h-16 min-w-0 items-center rounded-[18px] border border-line/20 bg-space/50 px-3.5 py-2.5 ${typing || thinking ? 'w-full' : 'flex-1'}`}>
                <textarea
                  ref={field}
                  // For a WebView without `field-sizing`; one that has it goes by the text.
                  rows={Math.min(4, 1 + Math.floor(shownText.length / 32))}
                  aria-label="Houston"
                  enterKeyHint="go"
                  value={shownText}
                  placeholder={placeholder(view, speaks)}
                  disabled={running}
                  onChange={(e) => setHoustonText(e.target.value)}
                  onFocus={() => {
                    // A tap into the text being understood stops that: it is the user's again.
                    stopThinking()
                    setKeyboard(true)
                  }}
                  onBlur={() => setKeyboard(false)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
                    e.preventDefault()
                    run()
                  }}
                  className={`block w-full resize-none overflow-y-auto border-0 bg-transparent p-0 fs-15 leading-[1.45] text-ink-100 caret-accent outline-none [field-sizing:content] placeholder:text-ink-900/85 ${typing || thinking ? 'max-h-36' : 'max-h-[calc(4.35em)]'}`}
                />
              </label>
              {thinking ? (
                <div className="flex h-16 items-center gap-3">
                  <span role="status" className="flex-1 pl-1 fs-14.5 font-semibold">Understanding</span>
                  <WideButton narrow onClick={stopThinking}>Stop</WideButton>
                </div>
              ) : typing ? (
                <div className="flex items-center justify-end gap-3">
                  {speaks && (
                    <HoustonDisc small label="Speak" disabled={running} onClick={() => {
                      field.current?.blur()
                      listen()
                    }}>
                      <MicGlyph size="small" />
                    </HoustonDisc>
                  )}
                  <button
                    type="button"
                    disabled={running || !shownText.trim()}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={run}
                    className="h-13 rounded-[26px] border border-line/34 bg-line/14 px-6 fs-15 font-bold text-ink-100 disabled:opacity-40"
                  >
                    Run
                  </button>
                </div>
              ) : (
                <HoustonDisc label="Speak" disabled={running} onClick={listen}>
                  <MicGlyph size="big" />
                </HoustonDisc>
              )}
            </div>
          )}
        </div>
      </BottomSheet>
    </TouchContext.Provider>
  )
}

function WideButton({ children, onClick, narrow = false }: { children: ReactNode; onClick: () => void; narrow?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-16 items-center justify-center gap-2 rounded-[18px] border border-line/24 bg-transparent p-0 fs-15 font-semibold text-ink-100 ${narrow ? 'w-[120px] flex-none' : 'min-w-0 flex-1'}`}
    >
      {children}
    </button>
  )
}

/** Nothing said needs no words: the field and the mic are back (88g 1). */
function recordingNote(phase: string, retry: () => void): ReactNode {
  if (phase === 'failed') return <>Couldn’t transcribe it. <TextLink onClick={retry}>Try again</TextLink></>
  if (phase === 'nomodel') return 'The speech model isn’t on the Mac any more. Download it there: Dictation in Settings.'
  if (phase !== 'denied') return null
  const { text, act, settings } = deniedLine()
  return (
    <>
      {text} {act}
      {settings && <TextLink onClick={() => window.location.assign('app-settings:')}>Open Settings</TextLink>}
    </>
  )
}
