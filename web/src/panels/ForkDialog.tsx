import { DEFAULT_PROVIDER, sessionHas } from '@orbital/shared/providers'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useOrbital } from '../store/store'
import { api, errorSentence } from '../lib/api'
import { reportError } from '../lib/errors'
import { FORK_WORDS, ORIGINAL_NOT_ENDED, type ForkMode } from '../lib/fork'
import { command, matches } from '../lib/keymap'
import { LOCAL_DEVICE, deviceOf, deviceOptions, type DeviceOption } from '../lib/devices'
import { cannotRunOn, sessionProvider } from '../lib/providers'
import type { ApiSession, GroupMember } from '../lib/types'
import { Dialog } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { Input, TextArea } from '../ui/Input'
import { KindGlyph } from '../ui/KindGlyph'
import { Segmented } from '../ui/Segmented'
import { Select } from '../ui/Select'
import { FolderChooser } from './FolderChooser'
import { FieldLabel } from './FieldLabel'

/** The devices a fork or handoff can go to; see `forkTargets`. */
export interface ForkTarget extends DeviceOption {
  /** The id the server's `to` takes: this device's own member id for `LOCAL_DEVICE`. */
  to: string | null
}

/**
 * A terminal's CLI is not Orbital's to end: it only forks. A handoff's
 * summary is written by the session's own provider.
 */
const handsOff = (session: Pick<ApiSession, 'capabilities'> & Partial<Pick<ApiSession, 'source'>>): boolean =>
  session.source !== 'terminal' && sessionHas(session, 'helperQueries')

/**
 * Where a session's fork or handoff may start (spec
 * 2026-11-29-fork-and-handoff-design § On another device): the devices New
 * session offers. A session of another member asks that member, which may
 * only start it there or back here; a fork needs a session that can leave its
 * device (`forkElsewhere`) and a member that takes a transcript (`forkIn`), and
 * either one where the session's provider can run (`cannotRunOn`).
 */
export function forkTargets(
  mode: ForkMode,
  session: Pick<ApiSession, 'machine' | 'capabilities'> & Partial<Pick<ApiSession, 'source'>>,
  members: GroupMember[] | undefined,
  now: number,
  /** Why the session's provider cannot run on a device; null where it can. */
  cannotRun: (deviceId: string) => string | null = () => null,
): ForkTarget[] {
  const selfId = members?.find((m) => m.self)?.id ?? null
  const home = deviceOf(session)
  const stays = mode === 'fork' && !sessionHas(session, 'forkElsewhere')
    ? `A fork stays on its device${handsOff(session) ? '. Hand off instead' : ''}`
    : null
  return deviceOptions(members, now)
    .filter((o) => home === LOCAL_DEVICE || o.id === LOCAL_DEVICE || o.id === home)
    .map((o) => {
      const member = members?.find((m) => m.id === o.id)
      const cannotFork = mode === 'fork' && o.id !== LOCAL_DEVICE && o.id !== home && member?.forkIn !== true
      const why = o.inert || o.id === home ? null : stays ?? (cannotFork ? 'Update Orbital there to fork to it' : cannotRun(o.id))
      return {
        ...o,
        inert: o.inert || why !== null,
        sub: why ?? o.sub,
        to: o.id === LOCAL_DEVICE ? selfId : o.id,
      }
    })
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
 * word about uncommitted work that stays behind. While the request is out
 * it cannot be closed: a handoff closed and asked again would write a
 * second handoff and start a second session.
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
  const canFork = session === undefined || sessionHas(session, 'fork')
  const canHandOff = session === undefined || handsOff(session)
  const effectiveMode: ForkMode = !canHandOff ? 'fork' : canFork ? mode : 'handoff'
  const providers = useOrbital((s) => s.providers)
  const machineProviders = useOrbital((s) => s.machineProviders)
  const providersFailed = useOrbital((s) => s.providersFailed)
  const loadProviders = useOrbital((s) => s.loadProviders)
  const others = open && session !== undefined && sessionProvider(session) !== DEFAULT_PROVIDER
  useEffect(() => {
    if (!others) return
    for (const m of members ?? []) if (!m.self && m.kind !== 'phone' && m.state === 'online') void loadProviders({ machine: m.id })
    // Asked once for each opening; a member that comes back is asked again by the store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [others])
  const targets = useMemo(
    () => (session
      ? forkTargets(effectiveMode, session, members, Date.now(), (id) => cannotRunOn(
        session, id !== LOCAL_DEVICE ? machineProviders[id] : providersFailed[id] ? undefined : providers, providersFailed[id],
      ))
      : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effectiveMode, session?.machine, session?.provider, session?.capabilities, session?.source, members, open, providers, machineProviders, providersFailed],
  )
  const home = session ? deviceOf(session) : LOCAL_DEVICE
  const [device, setDevice] = useState(home)
  const [cwd, setCwd] = useState('')
  const [note, setNote] = useState('')
  const [chooserOpen, setChooserOpen] = useState(false)
  const [pending, setPending] = useState(false)
  // Read at once by a second ⏎ before the render that would disable the button.
  const pendingRef = useRef(false)
  const [uncommitted, setUncommitted] = useState<number | null>(null)

  useEffect(() => {
    if (!open) {
      setNote('')
      setPending(false)
      pendingRef.current = false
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

  const close = useCallback(() => {
    if (!pendingRef.current) onClose()
  }, [onClose])

  const submit = useCallback(async () => {
    if (!targetId || pendingRef.current || !session) return
    const target = targets.find((t) => t.id === device)
    if (moving && (!target?.to || !cwd.trim())) return
    pendingRef.current = true
    setPending(true)
    try {
      const result = await api.forkSession(targetId, {
        mode: effectiveMode,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(moving && target?.to ? { to: target.to, cwd: cwd.trim() } : {}),
      })
      pendingRef.current = false
      onClose()
      if (result.originalEnded === false && effectiveMode === 'handoff') {
        useOrbital.setState({ toast: { kind: 'error', message: ORIGINAL_NOT_ENDED } })
      }
      if (result.sessionId) void useOrbital.getState().select(result.sessionId)
    } catch (err) {
      pendingRef.current = false
      reportError(err, errorSentence(err, FORK_WORDS[effectiveMode].failed))
      setPending(false)
    }
  }, [targetId, session, targets, device, moving, cwd, effectiveMode, note, onClose])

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

  const words = FORK_WORDS[effectiveMode]
  const showDevice = targets.length > 1
  const target = targets.find((t) => t.id === device)

  return (
    <Dialog
      open={open}
      title={words.title}
      eyebrow={effectiveMode === 'fork' ? 'fork' : 'handoff'}
      onClose={close}
      footerCaption="esc · ⏎ go"
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" size="lg" onClick={() => void submit()} disabled={pending || (moving && !cwd.trim())}>
            {pending ? words.pending : words.action}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {canHandOff && canFork && (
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
          // `relative`: the chooser hangs under the field, as New session's does.
          <div className="relative z-[2] flex flex-col gap-2">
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
            placeholder={words.note}
          />
        </div>
      </div>
    </Dialog>
  )
}
