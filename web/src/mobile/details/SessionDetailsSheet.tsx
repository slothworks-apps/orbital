import { useState, type ReactNode } from 'react'
import { api, ApiError } from '../../lib/api'
import { copySessionIdOrReport, reportError } from '../../lib/errors'
import { DIFF_ADDED_INK_CLASS, DIFF_REMOVED_INK_CLASS } from '../../lib/diff'
import { homePath } from '../../lib/format'
import { primaryTag } from '../../lib/primaryTag'
import { isReadOnly, pendingSetup, type ApiSession, type OrbitalModel } from '../../lib/types'
import { useMedia } from '../../store/media'
import { useOrbital } from '../../store/store'
import { useProviderMark, useSessionModels, useSessionProvider } from '../../store/useProviders'
import { endsTerminalProgram, providerModes } from '../../lib/providers'
import { moveToMainCheckout, reportClearFailure } from '../../store/sessionActions'
import { patchSession } from '../../store/patchSession'
import { useMobile } from '../state'
import { sessionSupports } from '../version'
import { useEndWorktreeRow } from '../../lib/useEndWorktreeRow'
import { Checkbox } from '../../ui/Checkbox'
import { TextArea } from '../../ui/Input'
import { forkEnabled } from '../../lib/experimental'
import { HoustonGlyph } from '../../houston/glyphs'
import { openHouston } from '../../houston/store'
import { useHoustonShown } from '../houston/shown'
import { FORK_WORDS, ORIGINAL_NOT_ENDED, type ForkMode } from '../../lib/fork'
import { useSessionAsOf, useSessionDeviceName, useSessionReady, useSessionRefusedLine } from '../useDevice'
import { BottomSheet, ConfirmBody } from '../ui'
import { noteOutcome } from '../menu/MenuOutcome'
import { RenameSheet } from '../menu/RenameSheet'
import { menuFor, type MenuItem } from '../../lib/sessionMenu'
import { leadsCrew } from '../../lib/crew'
import { workingDirOf } from '../../lib/types'
import { discardLabel, discardSentence, setupGit } from '../../lib/setup'
import { copySetupPrompt, discardSetup, retrySetup } from '../../store/setupActions'
import { startWithoutWorktreeOnPhone } from '../menu/withoutWorktree'
import { carriesHarness, clearKeepsLines, endCrewSentence, endStopsLines } from '../menu/sessionMenu'
import { TagSheet } from '../menu/TagSheet'
import { TagDot } from '../../ui/TagDot'
import { AlertFact, AlertPage, useOffersAlert } from '../alert/AlertPage'
import { asOfLabel } from '../format'
import { usedOfWindow } from '../limits/context'
import type { ContextReadout } from '../session/useContextReadout'
import { changesFact, checkoutText, prText } from './facts'
import { ModeFact, ModePage, useModeSwitchable } from './ModePage'
import { ModelFact, ModelPage, useModelSwitchable } from './ModelPage'
import { Deed, Fact, Hairline, Mono, SheetHead, Tile } from './parts'
import { MOVE_TO_MAIN_CHECKOUT, moveOutcome } from '../../lib/relocation'

type View =
  | 'details' | 'model' | 'mode' | 'alert'
  | 'end' | 'clear' | 'takeover' | 'rename' | 'tag' | 'discard' | 'fork' | 'handoff'

/** Buttons whose words do not fit half the sheet; each takes a line of its own. */
const WIDE_ITEMS: ReadonlySet<MenuItem> = new Set(['without-worktree', 'copy-prompt', 'move-to-repo'])

/**
 * SESSION DETAILS: everything about an open session that is not its state
 * (spec 2026-12-31-phone-session-details-design; canvas `Feature - Phone
 * session header` 89c, 89d) — where it works, what it runs with, and what can
 * be done with it. The title in the header opens it.
 *
 * One sheet whose content swaps in place: the details, a page for the model,
 * the permissions and the alert, End's and Clear's confirms, Rename, Tag.
 * Rename, tag and pin write at once and roll back with the composer's error
 * line on failure, as the desktop panel does; End and Clear only ever act
 * from their confirm. The worktrees and the context report are sheets of
 * their own and take this one's place.
 */
export function SessionDetailsSheet({
  session,
  whole,
  offline,
  context,
  onTrees,
  onClose,
}: {
  session: ApiSession
  /** The session with the crew it leads; `session` is the lead's own. */
  whole: ApiSession
  offline: boolean
  context: ContextReadout
  onTrees: () => void
  onClose: () => void
}) {
  const [view, setView] = useState<View>('details')
  /** The model a pick is waiting on the confirm for. */
  const [pendingModel, setPendingModel] = useState<OrbitalModel | null>(null)
  const [busy, setBusy] = useState(false)
  // A page whose choice can no longer be made (the Mac fell asleep, a terminal took the
  // session, Labs went off) gives way to the details, which say why.
  const usable: Partial<Record<View, boolean>> = {
    model: useModelSwitchable(session, offline),
    mode: useModeSwitchable(session, offline),
    alert: useOffersAlert(session) && !offline,
  }
  if (usable[view] === false) {
    setView('details')
    setPendingModel(null)
  }
  const tags = useOrbital((s) => s.tags)
  const models = useSessionModels(session)
  const provider = useSessionProvider(session)
  const id = session.id
  // Every item, tool images too: the total, as 24g puts it beside the row.
  const mediaCount = useMedia((s) => s.lists[session.id]?.length ?? 0)
  const tag = tags.find((t) => t.id === session.tagIds[0])
  const houston = useHoustonShown()
  const forks = useOrbital((s) => forkEnabled(s.settings)) && sessionSupports('fork', session.id)
  // Move to the main checkout, for a worktree session whose Mac serves it (spec
  // 2026-12-08-move-a-session-to-another-folder-design § Phone).
  const movable = session.git?.worktree === true && sessionSupports('relocate', session.id)
  const crew = leadsCrew(whole) ? whole.crew : null
  const shape = menuFor(whole, offline, sessionSupports('takeOver', session.id), forks, movable, crew != null)
  const [note, setNote] = useState('')
  const canTakeOver = shape.items.includes('takeover')
  const pinned = session.pinnedAt != null
  // Canvas 63h PHONE END SHEET: End offers to remove the worktree, as the
  // desktop's End does, with the same rules (`useEndWorktreeRow`). Read as
  // the sheet opens, so End's confirm has it at once; only from a Mac that
  // serves it.
  const endRow = useEndWorktreeRow(session, !offline && sessionSupports('worktreeLaunch', id))

  // The desktop panel's `commitTitle`: the store first, the old title back if the PATCH fails.
  const rename = (next: string) => {
    onClose()
    const previous = session.title
    patchSession(id, { title: next })
    api.renameSession(id, next).catch((err) => {
      patchSession(id, { title: previous })
      reportError(err, 'Failed to rename session')
    })
  }

  // The desktop panel's `selectTag`: one tag, replacing whatever the session wore.
  const pickTag = (tagId: number) => {
    onClose()
    const previous = session.tagIds
    if (previous.length === 1 && previous[0] === tagId) return
    patchSession(id, { tagIds: [tagId] })
    api.setSessionTags(id, [tagId]).catch((err) => {
      patchSession(id, { tagIds: previous })
      reportError(err, 'Failed to change the session tag')
    })
  }

  // The store's own pin: optimistic, rolled back with its toast.
  const togglePin = () => {
    onClose()
    void useOrbital.getState().setSessionPinned(id, !pinned)
  }

  const end = async () => {
    if (busy) return
    setBusy(true)
    try {
      const outcome = endRow.settle(await useOrbital.getState().endSession(id, endRow.hold()))
      // Refused (the worktree changed under the row): nothing ended; the
      // confirm stays, on the state read again, with a line saying so.
      if (!outcome.ended) {
        setBusy(false)
        return
      }
      noteOutcome({ sessionId: id, kind: 'ended' })
      // Ended, but the worktree stayed: said once, never as a failed End.
      if (outcome.stayed) useOrbital.setState({ toast: { kind: 'info', message: outcome.stayed } })
    } catch (err) {
      reportError(err, 'Failed to end the session')
    }
    onClose()
  }

  // The desktop's Take over. It always asks first here, as End does: from the
  // phone, someone may be typing into that terminal at the Mac.
  const takeOver = async () => {
    if (busy) return
    setBusy(true)
    try {
      await api.takeOver(id)
    } catch (err) {
      reportError(err, 'Failed to take over the session')
    }
    onClose()
  }

  // The desktop's Fork and Hand off, on the session's own device (spec
  // 2026-11-29-fork-and-handoff-design § Phone).
  const fork = async (mode: ForkMode) => {
    if (busy) return
    setBusy(true)
    try {
      const result = await api.forkSession(id, { mode, ...(note.trim() ? { note: note.trim() } : {}) })
      onClose()
      if (result.originalEnded === false && mode === 'handoff') useOrbital.setState({ toast: { kind: 'error', message: ORIGINAL_NOT_ENDED } })
      if (result.sessionId) useMobile.getState().openSession(result.sessionId)
    } catch (err) {
      reportError(err, FORK_WORDS[mode].failed)
      onClose()
    }
  }
  /** Back to the details; a note written for one of the two is not carried to the other. */
  const leaveFork = () => {
    setNote('')
    setView('details')
  }

  // `ClearDialog`'s Clear & start new, with its default: an unfinished harness goes on in the new session.
  const clear = async () => {
    if (busy) return
    setBusy(true)
    const carry = carriesHarness(useOrbital.getState().harnesses[id], session.harnessStep)
    try {
      const result = carry
        ? await api.clearSession(id, true, { carryHarness: true })
        : await api.clearSession(id, true)
      onClose()
      if (result.sessionId) {
        noteOutcome({ sessionId: result.sessionId, kind: 'cleared' })
        useMobile.getState().openSession(result.sessionId)
      }
    } catch (err) {
      reportClearFailure(err)
      onClose()
    }
  }

  // The desktop menu's Move to the main checkout: at once, or when the turn
  // ends; the line under the transcript says which. The worktree stays.
  const moveToRepo = () => {
    onClose()
    moveToMainCheckout(id, (answer) => noteOutcome({ sessionId: id, kind: 'moved', line: moveOutcome(answer) }))
  }

  // A worktree launch that has not started (spec
  // 2026-11-09-worktree-setup-in-background-design; canvas 66d).
  const [copied, setCopied] = useState(false)
  const copyPrompt = () => void copySetupPrompt(id).then(setCopied)
  // The id is the session's own: it is copied here, with nothing asked of the
  // Mac. 79f THE RECEIPT: the sheet closes and the ✓ row says what was copied.
  const copyId = () => {
    onClose()
    void copySessionIdOrReport(id).then((landed) => {
      if (landed) noteOutcome({ sessionId: id, kind: 'copied-id' })
    })
  }
  const discard = async () => {
    if (busy) return
    setBusy(true)
    try {
      await discardSetup(id)
      onClose()
      // The session is gone: back to the list it was opened from.
      if (useMobile.getState().sessionId === id) useMobile.getState().goBack()
    } catch (err) {
      setBusy(false)
      // 409: the worktree got ready while the sheet was open; a session that
      // ran is ended, not discarded.
      if (err instanceof ApiError && err.status === 409) setView('end')
      else reportError(err, 'Failed to discard the session')
    }
  }

  const title = session.title || 'Untitled session'

  const has = (item: MenuItem) => shape.items.includes(item)
  /** `error-log` has none: the phone has no error log of its own; the Mac's holds the detail. */
  const deeds: Partial<Record<MenuItem, { label: string; press: () => void }>> = {
    // Canvas 66d: the ways out of a worktree launch that has not started.
    retry: {
      label: 'Try again',
      press: () => {
        onClose()
        retrySetup(id)
      },
    },
    'without-worktree': {
      label: 'Start without a worktree',
      press: () => {
        onClose()
        startWithoutWorktreeOnPhone(id)
      },
    },
    'copy-prompt': { label: copied ? 'Copied' : 'Copy first prompt', press: copyPrompt },
    'move-to-repo': { label: MOVE_TO_MAIN_CHECKOUT, press: moveToRepo },
    takeover: { label: 'Take over…', press: () => setView('takeover') },
    clear: { label: 'Clear…', press: () => setView('clear') },
    end: { label: crew ? 'End crew…' : 'End session…', press: () => setView('end') },
    discard: { label: `${session.setup ? discardLabel(session.setup) : 'Discard'}…`, press: () => setView('discard') },
  }

  let body: ReactNode = null
  if (view === 'discard') {
    body = (
      <ConfirmBody
        eyebrow="/END"
        title="Discard this session?"
        body={
          <>
            <span className="block font-mono text-ink-100 [overflow-wrap:anywhere]">{title}</span>
            <span className="mt-0.5 block">
              {session.setup ? discardSentence(session.setup) : 'Nothing was set up and nothing is on disk.'}
            </span>
          </>
        }
        confirmLabel="Discard"
        // 66d: Copy prompt sits between the two, so the text can leave with you.
        also={{ label: copied ? 'Copied' : 'Copy prompt', onPress: copyPrompt }}
        onConfirm={() => void discard()}
        onCancel={() => setView('details')}
        busy={busy}
        cancelWaits
      />
    )
  } else if (view === 'end') {
    const stops = endStopsLines(session, Date.now())
    body = (
      <ConfirmBody
        // Copy from canvas 10i End confirm, the desktop EndDialog's words with the phone's "Ended".
        eyebrow="/END"
        title={crew ? 'End the crew?' : 'End this session?'}
        // The title on a line of its own, then the sentence (canvas 63i).
        body={
          <>
            <span className="block font-mono text-ink-100 [overflow-wrap:anywhere]">{title}</span>
            <span className="mt-0.5 block">{crew ? endCrewSentence(crew) : 'Stops and moves to Ended — the transcript stays readable there.'}</span>
          </>
        }
        detail={stops.length > 0 ? <Lines lines={stops} /> : undefined}
        extra={
          endRow.copy || endRow.note ? (
            <>
              {endRow.copy && (
                <WorktreeEndRow
                  busy={busy}
                  ticked={endRow.ticked}
                  line={endRow.copy.line}
                  loses={endRow.copy.loses}
                  onToggle={endRow.toggle}
                />
              )}
              {endRow.note && <p className="mt-2 px-1 fs-12.5 leading-[1.45] text-ink-900/70">{endRow.note}</p>}
            </>
          ) : undefined
        }
        confirmLabel={endRow.endLabel}
        onConfirm={() => void end()}
        onCancel={() => setView('details')}
        busy={busy}
        // 63i ENDING…: Cancel waits with the rest until the End answers.
        cancelWaits
      />
    )
  } else if (view === 'takeover') {
    body = (
      <ConfirmBody
        // The desktop TakeOverDialog's words.
        eyebrow="TAKE OVER"
        title={endsTerminalProgram(session) ? 'Take over from the terminal?' : 'Take over the session?'}
        body={
          endsTerminalProgram(session) ? (
            <>
              <span className="font-mono text-ink-100">{title}</span> runs in a terminal on the Mac. Taking it over
              quits the CLI there, and whatever it is doing stops; the conversation goes on here.
            </>
          ) : (
            <>
              <span className="font-mono text-ink-100">{title}</span> comes from another program on the Mac. Close it
              there first: the conversation goes on here only once nothing else has it open.
            </>
          )
        }
        confirmLabel="Take over"
        onConfirm={() => void takeOver()}
        onCancel={() => setView('details')}
        busy={busy}
      />
    )
  } else if (view === 'clear') {
    body = (
      <ConfirmBody
        // Copy from canvas 10i Clear confirm.
        eyebrow="/CLEAR"
        title="Clear and start over?"
        body="The conversation is cleared and a fresh one starts in the same folder, tag, model and mode. The old transcript moves to Ended."
        detail={<Lines lines={clearKeepsLines(session, tags, models, providerModes(session.provider, provider)?.list)} />}
        confirmLabel="Clear and start over"
        onConfirm={() => void clear()}
        onCancel={() => setView('details')}
        busy={busy}
      />
    )
  } else if (view === 'fork' || view === 'handoff') {
    const words = FORK_WORDS[view]
    body = (
      <ConfirmBody
        eyebrow={view === 'fork' ? '/FORK' : '/HANDOFF'}
        title={words.title}
        body={words.body}
        extra={
          <TextArea
            aria-label="Note"
            size="lg"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={`Note · ${words.note}`}
            className="mt-3 w-full"
          />
        }
        confirmLabel={busy ? words.pending : words.action}
        onConfirm={() => void fork(view)}
        onCancel={leaveFork}
        busy={busy}
      />
    )
  } else if (view === 'rename') {
    body = <RenameSheet title={session.title} onSave={rename} onCancel={() => setView('details')} />
  } else if (view === 'tag') {
    body = (
      <>
        <TagSheet tags={tags} currentId={tag?.id} onPick={pickTag} />
        <div className="h-4" />
      </>
    )
  }

  const toDetails = () => setView('details')
  // An End on its way keeps the sheet, as the desktop's dialog does (63i ENDING…); a Discard cannot be taken back either.
  const held = busy && (view === 'end' || view === 'discard')
  const back =
    view === 'details' ? undefined
    : held ? ignore
    : view === 'model' && pendingModel ? () => setPendingModel(null)
    : view === 'fork' || view === 'handoff' ? leaveFork
    : toDetails

  return (
    <BottomSheet
      label="Session details"
      variant="details"
      // Not over a form or a confirm: a drag inside a written note would throw it away.
      swipeToDismiss={body === null}
      onDismiss={held ? ignore : onClose}
      onBack={back}
    >
      {view === 'details' ? (
        <>
          <SheetHead eyebrow="SESSION DETAILS" title={title} sub={<Folder session={session} />} onClose={onClose} />
          <div data-sheet-scroll className="min-h-0 overflow-y-auto overscroll-contain">
            <Standing session={session} offline={offline} canTakeOver={canTakeOver} />
            <Checkout session={session} onTrees={onTrees} />
            {context.reading && (
              <Fact
                name="Context"
                sub={context.open ? 'full report' : undefined}
                onPress={context.open && (() => {
                  onClose()
                  context.open?.()
                })}
              >
                {usedOfWindow(context.reading)}
              </Fact>
            )}
            <ModelFact session={session} offline={offline} onOpen={() => setView('model')} />
            <ModeFact session={session} offline={offline} onOpen={() => setView('mode')} />
            <AlertFact session={session} offline={offline} onOpen={() => setView('alert')} />
            <RunsOn session={session} />
            <Hairline />
            <div className="grid grid-cols-[repeat(auto-fill,minmax(calc(74px*var(--text-scale,1)),1fr))] gap-0.5 px-3">
              {/* 24g, 24h B: absent without media. */}
              {mediaCount > 0 && (
                <Tile
                  icon="media"
                  label="Media"
                  onPress={() => {
                    onClose()
                    useMobile.getState().openMedia(id)
                  }}
                />
              )}
              {has('rename') && <Tile icon="rename" label="Rename" disabled={shape.inert} onPress={() => setView('rename')} />}
              {has('tag') && <Tile icon="tag" label="Tag" disabled={shape.inert} onPress={() => setView('tag')} />}
              {has('pin') && <Tile icon="pin" label={pinned ? 'Unpin' : 'Pin'} disabled={shape.inert} onPress={togglePin} />}
              {has('fork') && <Tile icon="fork" label="Fork" disabled={shape.inert} onPress={() => setView('fork')} />}
              {has('handoff') && <Tile icon="handoff" label="Hand off" disabled={shape.inert} onPress={() => setView('handoff')} />}
              <Tile icon="copy" label="Copy ID" onPress={copyId} />
            </div>
            {shape.items.some((item) => deeds[item]) && (
              <div className="flex flex-wrap gap-2.5 px-[18px] pb-1 pt-2">
                {shape.items.map((item) => {
                  const deed = deeds[item]
                  return deed && <Deed key={item} label={deed.label} wide={WIDE_ITEMS.has(item)} disabled={shape.inert} onPress={deed.press} />
                })}
              </div>
            )}
            {/* 89a: the lower edge fades while there is more under it. */}
            <div aria-hidden className="pointer-events-none sticky bottom-0 h-5 bg-linear-to-t from-panel-solid to-transparent" />
          </div>
          {houston && <HoustonRow onClose={onClose} />}
        </>
      ) : view === 'model' ? (
        <ModelPage session={session} pending={pendingModel} onPending={setPendingModel} onBack={toDetails} onClose={onClose} />
      ) : view === 'mode' ? (
        <ModePage session={session} onBack={toDetails} onClose={onClose} />
      ) : view === 'alert' ? (
        <AlertPage session={session} onBack={toDetails} onClose={onClose} />
      ) : (
        // The confirms and forms keep the insets of the sheet they were drawn in (10i).
        <div data-sheet-scroll className="min-h-0 overflow-y-auto overscroll-contain px-2.5">{body}</div>
      )}
    </BottomSheet>
  )
}

const ignore = () => {}

/** Under the title: the tag's dot and the folder, whole. */
function Folder({ session }: { session: ApiSession }) {
  const tag = useOrbital((s) => primaryTag(session.tagIds, s.tags))
  return (
    <div className="mt-1 flex items-center gap-[7px] font-mono fs-11.5 text-ink-900/85">
      <TagDot hue={tag?.hue} />
      <span className="[overflow-wrap:anywhere]">{homePath(session.cwd)}</span>
    </div>
  )
}

/**
 * 89g: the way to Houston, under a line of its own and outside what scrolls,
 * since it is about anything in Orbital and not this session. It asks the Mac
 * that answers it, so this session's own may be asleep.
 */
function HoustonRow({ onClose }: { onClose: () => void }) {
  const ready = useSessionReady(null)
  const macName = useSessionDeviceName(null)
  const faded = ready ? '' : 'opacity-42'
  return (
    <button
      type="button"
      disabled={!ready}
      onClick={() => {
        onClose()
        openHouston()
      }}
      className="flex min-h-13 w-full shrink-0 items-center gap-3 border-t border-line/18 bg-line/5 px-[18px] py-1.5 text-left"
    >
      <span className={`shrink-0 text-ink-100 ${faded}`}><HoustonGlyph size={20} /></span>
      <span className={`fs-14.5 font-semibold text-ink-100 ${faded}`}>Houston</span>
      <span className="min-w-0 flex-1 text-right fs-12 leading-[1.35] text-ink-900/85">
        {ready ? 'for anything in Orbital' : `when ${macName ?? 'your Mac'} wakes`}
      </span>
    </button>
  )
}

/** Why nothing here can be changed: its device is out of reach, or a terminal owns the session (89c). */
function Standing({ session, offline, canTakeOver }: { session: ApiSession; offline: boolean; canTakeOver: boolean }) {
  const device = useSessionDeviceName(session.id) ?? 'Your Mac'
  const refused = useSessionRefusedLine(session.id)
  const asOf = useSessionAsOf(session.id)
  const line = offline
    ? (refused ??
      `${device} is asleep. This is how it was${asOf === null ? '' : `, ${asOfLabel(asOf, Date.now())}`}; you can change it when it wakes.`)
    : isReadOnly(session)
      ? canTakeOver
        ? 'Started in Terminal. Take it over to go on here.'
        : 'Started in Terminal. Reply, change the model and end it there.'
      : null
  if (line === null) return null
  return (
    <p className="mx-[18px] mb-2 mt-0.5 rounded-[12px] border border-dashed border-line/26 px-[13px] py-2.5 fs-13 leading-[1.5] text-pretty text-ink-600/88">
      {line}
    </p>
  )
}

/** The checkout: branch, other worktrees in use, changes, pull request. Nothing at all outside git. */
function Checkout({ session, onTrees }: { session: ApiSession; onTrees: () => void }) {
  const device = useSessionDeviceName(session.id) ?? 'the Mac'
  // A worktree launch not started yet: the branch it is getting, or what stands in for one (canvas 66d).
  const notStarted = pendingSetup(session)
  const setup = notStarted ? setupGit(notStarted) : null
  const git = setup ? setup.git : session.git
  const trees = session.otherTrees?.length ?? 0
  if (!git && trees === 0) return null
  const { lines, pr } = session.branch ?? {}
  const changes = lines && changesFact(lines)
  return (
    <>
      {git && (
        <Fact name="Branch" sub={checkoutText(git, workingDirOf(session), setup)}>
          <Mono italic={setup?.standIn}>{git.ref}</Mono>
        </Fact>
      )}
      {trees > 0 && (
        <Fact name="Worktrees" sub="by its subagents" onPress={onTrees}>
          {trees} in use
        </Fact>
      )}
      {changes && (
        <Fact name="Changes" sub={changes.sub}>
          {changes.total ? (
            <Mono>
              <span className={DIFF_ADDED_INK_CLASS}>{changes.total.added}</span>{' '}
              <span className={DIFF_REMOVED_INK_CLASS}>{changes.total.removed}</span>
            </Mono>
          ) : (
            'None yet'
          )}
        </Fact>
      )}
      {pr && (
        <Fact
          name="Pull request"
          sub={prText(pr)}
          end={
            <button
              type="button"
              onClick={() => window.open(pr.url, '_blank', 'noopener')}
              className="flex min-h-11 shrink-0 items-center whitespace-nowrap fs-13 font-semibold text-sky"
            >
              Open on GitHub ↗
            </button>
          }
        >
          #{pr.number}
        </Fact>
      )}
      {/* Missing while the switches are off, and while the Mac has nothing to report: the phone cannot tell which. */}
      {git && !setup && !session.branch && (
        <Fact name="Changes" sub={`Line changes and pull requests show here when they are on in Settings → Appearance on ${device}`}>
          Nothing to show
        </Fact>
      )}
      <Hairline />
    </>
  )
}

/** Which device and which provider, only while there is more than one of either. */
function RunsOn({ session }: { session: ApiSession }) {
  const device = useSessionDeviceName(session.id)
  const several = useMobile((s) => s.devices.length > 1)
  const provider = useProviderMark(session)
  if (several && device) return <Fact name="Runs on" sub={provider ? `provider ${provider}` : undefined}>{device}</Fact>
  return provider ? <Fact name="Runs on">{provider}</Fact> : null
}

/**
 * End's "Also remove worktree" row on the phone (canvas 63h PHONE END SHEET):
 * a 60px row whose checkbox is the 22px `touch` box. Its line names what the
 * variant keeps or, ticked in C2a, what goes — in the soft error ink.
 */
function WorktreeEndRow({ busy, ticked, line, loses, onToggle }: { busy: boolean; ticked: boolean; line: string; loses: boolean; onToggle: () => void }) {
  return (
    // 63i ENDING…: the checkbox dims with the buttons while the End is under way.
    <div className="mt-3.5 flex min-h-15 items-center rounded-[12px] border border-line/12 bg-space-deep/60 px-3.5 py-2.5">
      <Checkbox
        size="touch"
        checked={ticked}
        onChange={onToggle}
        disabled={busy}
        label={
          <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
            <span className="fs-14 font-semibold">Also remove worktree</span>
            <span
              className={[
                'fs-12.5 leading-[1.4] transition-colors duration-150 ease-[ease]',
                loses ? 'text-danger-pale' : 'text-ink-900/70',
              ].join(' ')}
            >
              {line}
            </span>
          </span>
        }
      />
    </div>
  )
}

/** The confirm's mono well, one line each (canvas 10i: "stops with it", "keeps"). */
function Lines({ lines }: { lines: string[] }) {
  // canvas 10i sets the well's lines at 1.7, a touch looser than 10b's.
  return (
    <div className="leading-[1.7]">
      {lines.map((line, at) => (
        <div key={at}>{line}</div>
      ))}
    </div>
  )
}
