import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useOrbital } from '../store/store'
import { api, errorSentence } from '../lib/api'
import { reportError } from '../lib/errors'
import { command, matches } from '../lib/keymap'
import { LOCAL_DEVICE, deviceOf, deviceOptions, type DeviceOption } from '../lib/devices'
import type { ApiSession, GroupMember } from '../lib/types'
import { Dialog } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { Input, TextArea } from '../ui/Input'
import { KindGlyph } from '../ui/KindGlyph'
import { Segmented } from '../ui/Segmented'
import { Select } from '../ui/Select'
import { FolderChooser } from './FolderChooser'

export type ForkMode = 'fork' | 'handoff'

/** The devices a fork or handoff can go to; see `forkTargets`. */
export interface ForkTarget extends DeviceOption {
  /** The id the server's `to` takes: this device's own member id for `LOCAL_DEVICE`. */
  to: string | null
}

/**
 * Where a session's fork or handoff may start (spec
 * 2026-11-29-fork-and-handoff-design § On another device): the devices New
 * session offers. A session of another member asks that member, which may
 * only start it there or back here; a fork needs a member that takes a
 * transcript (`forkIn`).
 */
export function forkTargets(
  mode: ForkMode,
  session: Pick<ApiSession, 'machine'>,
  members: GroupMember[] | undefined,
  now: number,
): ForkTarget[] {
  const selfId = members?.find((m) => m.self)?.id ?? null
  const home = deviceOf(session)
  return deviceOptions(members, now)
    .filter((o) => home === LOCAL_DEVICE || o.id === LOCAL_DEVICE || o.id === home)
    .map((o) => {
      const member = members?.find((m) => m.id === o.id)
      const cannotFork = mode === 'fork' && o.id !== LOCAL_DEVICE && o.id !== home && member?.forkIn !== true
      return {
        ...o,
        inert: o.inert || cannotFork,
        sub: cannotFork && !o.inert ? 'Update Orbital there to fork to it' : o.sub,
        to: o.id === LOCAL_DEVICE ? selfId : o.id,
      }
    })
}

/** Mono kicker, as New session's (canvas 1d). */
function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="flex items-center gap-2 font-mono fs-10 tracking-[0.16em] text-ink-900/60">
      {children}
    </label>
  )
}

const WORDS: Record<ForkMode, { title: string; body: string; action: string; pending: string }> = {
  fork: {
    title: 'Fork this session?',
    body: 'A new session starts with a copy of the whole conversation, in the same folder, model, mode and tag. This one keeps running.',
    action: 'Fork',
    pending: 'Forking…',
  },
  handoff: {
    title: 'Hand this session off?',
    body: 'The session writes a handoff — what it is doing, what is done and what is left. A new session starts from it with a clean context, and this one ends.',
    action: 'Hand off',
    pending: 'Writing the handoff…',
  },
}

export interface ForkDialogProps {
  open: boolean
  mode: ForkMode
  sessionId: string | null
  onClose: () => void
}

/**
 * Fork and Hand off (spec 2026-11-29-fork-and-handoff-design § Surfaces):
 * the mode, a note, and — in a group — the device and its folder, with a
 * word about uncommitted work that stays behind.
 */
export function ForkDialog({ open, mode: openedAs, sessionId, onClose }: ForkDialogProps) {
  const [targetId, setTargetId] = useState<string | null>(null)
  const wasOpenRef = useRef(false)
  const [mode, setMode] = useState<ForkMode>(openedAs)
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setTargetId(sessionId)
      setMode(openedAs)
    }
    wasOpenRef.current = open
  }, [open, sessionId, openedAs])

  const session = useOrbital((s) => (targetId ? s.sessions[targetId] : undefined))
  const members = useOrbital((s) => (open ? s.remote?.group?.members : undefined))
  // A terminal's CLI is not Orbital's to end: it only forks.
  const handsOff = session?.source !== 'terminal'
  const effectiveMode: ForkMode = handsOff ? mode : 'fork'
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const targets = useMemo(() => (session ? forkTargets(effectiveMode, session, members, Date.now()) : []), [effectiveMode, session?.machine, members, open])
  const home = session ? deviceOf(session) : LOCAL_DEVICE
  const [device, setDevice] = useState(home)
  const [cwd, setCwd] = useState('')
  const [note, setNote] = useState('')
  const [chooserOpen, setChooserOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [uncommitted, setUncommitted] = useState<number | null>(null)

  useEffect(() => {
    if (!open) {
      setNote('')
      setPending(false)
      setChooserOpen(false)
      setUncommitted(null)
      return
    }
    if (!session) return
    setDevice(deviceOf(session))
    setCwd(session.cwd)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session?.id])

  // A device the mode cannot go to falls back to the session's own.
  useEffect(() => {
    if (targets.length > 0 && !targets.some((t) => t.id === device && !t.inert)) setDevice(home)
  }, [targets, device, home])

  const moving = device !== home
  useEffect(() => {
    if (!open || !moving || !targetId) return
    let live = true
    api.forkCheck(targetId).then((r) => live && setUncommitted(r.uncommitted)).catch(() => live && setUncommitted(null))
    return () => {
      live = false
    }
  }, [open, moving, targetId])

  const submit = useCallback(async () => {
    if (!targetId || pending || !session) return
    const target = targets.find((t) => t.id === device)
    if (moving && (!target?.to || !cwd.trim())) return
    setPending(true)
    try {
      const result = await api.forkSession(targetId, {
        mode: effectiveMode,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(moving && target?.to ? { to: target.to, cwd: cwd.trim() } : {}),
      })
      onClose()
      if (result.sessionId) void useOrbital.getState().select(result.sessionId)
    } catch (err) {
      reportError(err, errorSentence(err, effectiveMode === 'fork' ? 'Failed to fork the session' : 'Failed to hand off the session'))
      setPending(false)
    }
  }, [targetId, pending, session, targets, device, moving, cwd, effectiveMode, note, onClose])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (!matches(command('dialogs.confirm').chords[0], e)) return
      if ((e.target as HTMLElement | null)?.tagName === 'TEXTAREA') return
      e.preventDefault()
      void submit()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, submit])

  const words = WORDS[effectiveMode]
  const showDevice = targets.length > 1
  const target = targets.find((t) => t.id === device)

  return (
    <Dialog
      open={open}
      title={words.title}
      eyebrow={effectiveMode === 'fork' ? 'fork' : 'handoff'}
      onClose={onClose}
      footerCaption="esc · ⏎ go"
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" size="lg" onClick={() => void submit()} disabled={pending || (moving && !cwd.trim())}>
            {pending ? words.pending : words.action}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {handsOff && (
          <Segmented
            label="Fork or hand off"
            size="field"
            value={effectiveMode}
            onChange={setMode}
            options={[
              { value: 'fork', label: 'Fork' },
              { value: 'handoff', label: 'Hand off' },
            ]}
          />
        )}
        <p className="fs-13 leading-[1.55] text-ink-600/85 [text-wrap:pretty]">{words.body}</p>
        {showDevice && (
          <div className="flex flex-col gap-2">
            <FieldLabel>DEVICE</FieldLabel>
            <Select
              variant="device"
              aria-label="Device"
              className="w-full"
              value={device}
              onChange={setDevice}
              options={targets.map((o) => ({
                value: o.id,
                label: o.label,
                sub: o.sub,
                inert: o.inert,
                glyph: <KindGlyph kind={o.kind} untitled />,
              }))}
            />
          </div>
        )}
        {moving && (
          <div className="flex flex-col gap-2">
            <FieldLabel htmlFor="fork-cwd">FOLDER ON {target?.name.toUpperCase() ?? 'THAT DEVICE'}</FieldLabel>
            <div className="flex gap-2">
              <Input id="fork-cwd" font="mono" size="sm" className="min-w-0 flex-1" value={cwd} onChange={(e) => setCwd(e.target.value)} />
              {target && target.id !== LOCAL_DEVICE && (
                <Button variant="ghost" size="beside-field" onClick={() => setChooserOpen((v) => !v)}>
                  Browse…
                </Button>
              )}
            </div>
            {chooserOpen && target && target.id !== LOCAL_DEVICE && (
              <FolderChooser
                key={target.id}
                machine={target.id}
                name={target.name}
                kind={target.kind}
                start={cwd}
                recents={[]}
                onChoose={(path) => {
                  setCwd(path)
                  setChooserOpen(false)
                }}
                onCancel={() => setChooserOpen(false)}
              />
            )}
            {uncommitted !== null && uncommitted > 0 && (
              <p role="note" className="fs-12 leading-[1.5] text-warning [text-wrap:pretty]">
                {uncommitted === 1 ? '1 uncommitted change stays' : `${uncommitted} uncommitted changes stay`} on this
                device: only the conversation moves. Commit and push first if the new session needs them.
              </p>
            )}
          </div>
        )}
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor="fork-note">NOTE · OPTIONAL</FieldLabel>
          <TextArea
            id="fork-note"
            size="sm"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={effectiveMode === 'fork' ? 'What the fork should try instead…' : 'What the new session should do next…'}
            className="resize-y"
          />
        </div>
      </div>
    </Dialog>
  )
}
