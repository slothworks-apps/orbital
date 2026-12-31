import { useState, type ReactNode } from 'react'
import { api, ApiError } from '../../lib/api'
import { copySessionIdOrReport, reportError } from '../../lib/errors'
import { IdCardGlyph } from '../../ui/UtilityButton'
import { shortSessionId } from '../../lib/orbitalMentions'
import { tagColor, type ApiSession } from '../../lib/types'
import { useMedia } from '../../store/media'
import { useOrbital } from '../../store/store'
import { useSessionModels, useSessionProvider } from '../../store/useProviders'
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
import { useSessionDeviceName, useSessionRefusedLine } from '../useDevice'
import { BottomSheet, ConfirmBody } from '../ui'
import { noteOutcome } from './MenuOutcome'
import { RenameSheet } from './RenameSheet'
import { leadsCrew } from '../../lib/crew'
import { DELIBERATE_ITEMS, MOVE_ITEM, menuFor, type MenuItem } from '../../lib/sessionMenu'
import { repoOfWorktreeDir } from '@orbital/shared/worktree'
import { workingDirOf } from '../../lib/types'
import { discardLabel, discardSentence } from '../../lib/setup'
import { copySetupPrompt, discardSetup, retrySetup } from '../../store/setupActions'
import { startWithoutWorktreeOnPhone } from './withoutWorktree'
import { carriesHarness, clearKeepsLines, endCrewSentence, endStopsLines } from './sessionMenu'
import { SHEET_LABEL, TagSheet } from './TagSheet'
import { MOVE_TO_MAIN_CHECKOUT, folderName, moveOutcome } from '../../lib/relocation'

type View = 'menu' | 'end' | 'clear' | 'takeover' | 'rename' | 'tag' | 'discard' | 'fork' | 'handoff'

/**
 * The ⋯ sheet (spec 2026-10-05-mobile-next § 4; canvas 10i, 10j): one
 * bottom sheet whose content swaps in place — the menu, End's and Clear's
 * confirms, Rename, Change tag. Rename, tag and pin write at once and roll
 * back with the composer's error line on failure, as the desktop panel does;
 * End and Clear only ever act from their confirm.
 */
/** ✎ with the text-presentation selector: Android draws the bare character as a colour emoji. */
const TEXT_PENCIL = '\u270E\uFE0E'

export function SessionMenuSheet({
  session,
  offline,
  onClose,
}: {
  session: ApiSession
  offline: boolean
  onClose: () => void
}) {
  const [view, setView] = useState<View>('menu')
  const [busy, setBusy] = useState(false)
  const tags = useOrbital((s) => s.tags)
  const models = useSessionModels(session)
  const provider = useSessionProvider(session)
  const macName = useSessionDeviceName(session.id)
  const refused = useSessionRefusedLine(session.id)
  const id = session.id
  // Every item, tool images too: the total, as 24g puts it beside the row.
  const mediaCount = useMedia((s) => s.lists[session.id]?.length ?? 0)
  const tag = tags.find((t) => t.id === session.tagIds[0])
  const houston = useHoustonShown()
  const forks = useOrbital((s) => forkEnabled(s.settings)) && sessionSupports('fork', session.id)
  // Move to the main checkout, for a worktree session whose Mac serves it (spec
  // 2026-12-08-move-a-session-to-another-folder-design § Phone).
  const movable = session.git?.worktree === true && sessionSupports('relocate', session.id)
  const crew = leadsCrew(session) ? session.crew : null
  const shape = menuFor(session, offline, sessionSupports('takeOver', session.id), forks, movable, crew != null)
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
  /** Back to the menu; a note written for one of the two is not carried to the other. */
  const leaveFork = () => {
    setNote('')
    setView('menu')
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

  let body: ReactNode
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
        onCancel={() => setView('menu')}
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
        onCancel={() => setView('menu')}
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
        onCancel={() => setView('menu')}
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
        onCancel={() => setView('menu')}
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
    body = <RenameSheet title={session.title} onSave={rename} onCancel={() => setView('menu')} />
  } else if (view === 'tag') {
    body = (
      <>
        <TagSheet tags={tags} currentId={tag?.id} onPick={pickTag} />
        <div className="h-4" />
      </>
    )
  } else {
    const rows: Record<MenuItem, ReactNode> = {
      rename: <Row key="rename" glyph={<span className="text-ink-500/70">{TEXT_PENCIL}</span>} label="Rename" onPress={() => setView('rename')} />,
      tag: (
        <Row
          key="tag"
          glyph={<span className="block h-2 w-2 rounded-full" style={{ background: tag ? tagColor(tag.hue) : 'var(--state-neutral)' }} />}
          label="Change tag"
          hint={<span className="text-ink-900/60">{tag ? `${tag.name} ›` : '›'}</span>}
          onPress={() => setView('tag')}
        />
      ),
      pin: (
        <Row
          key="pin"
          glyph={<PinGlyph />}
          label={pinned ? 'Unpin' : 'Pin to top'}
          hint={pinned ? <span className="text-accent">pinned</span> : undefined}
          onPress={togglePin}
        />
      ),
      takeover: (
        <Row
          key="takeover"
          glyph={<span className="text-ink-500/70">→</span>}
          label="Take over"
          hint={<AsksFirst />}
          onPress={() => setView('takeover')}
        />
      ),
      fork: (
        <Row key="fork" glyph={<span className="text-ink-500/70">⑂</span>} label="Fork" hint={<AsksFirst />} onPress={() => setView('fork')} />
      ),
      handoff: (
        <Row key="handoff" glyph={<span className="text-ink-500/70">⇥</span>} label="Hand off" hint={<AsksFirst />} onPress={() => setView('handoff')} />
      ),
      'move-to-repo': (
        <Row
          key="move-to-repo"
          glyph={<FolderGlyph />}
          label={MOVE_TO_MAIN_CHECKOUT}
          // 75d: the repository it goes to, on the right.
          hint={<span className="text-ink-900/50">{folderName(repoOfWorktreeDir(workingDirOf(session)))}</span>}
          onPress={moveToRepo}
        />
      ),
      clear: (
        <Row
          key="clear"
          glyph={<span className="text-ink-500/70">↺</span>}
          label="Clear and start over"
          hint={<AsksFirst />}
          onPress={() => setView('clear')}
        />
      ),
      end: (
        <Row
          key="end"
          glyph={<span className="box-border block h-[9px] w-[9px] rounded-[1.5px] border-[1.5px] border-ink-500/70" />}
          label={crew ? 'End crew' : 'End session'}
          hint={<AsksFirst />}
          onPress={() => setView('end')}
        />
      ),
      // Canvas 66d: the ways out of a worktree launch that has not started.
      retry: (
        <Row
          key="retry"
          glyph={<span className="text-ink-500/70">↻</span>}
          label="Try again"
          onPress={() => {
            onClose()
            retrySetup(id)
          }}
        />
      ),
      'without-worktree': (
        <Row
          key="without-worktree"
          glyph={<span className="text-ink-500/70">→</span>}
          label="Start without a worktree"
          onPress={() => {
            onClose()
            startWithoutWorktreeOnPhone(id)
          }}
        />
      ),
      'copy-prompt': (
        <Row
          key="copy-prompt"
          glyph={<span className="text-ink-500/70">⧉</span>}
          label={copied ? 'Copied' : 'Copy first prompt'}
          onPress={copyPrompt}
        />
      ),
      // The phone has no error log of its own; the Mac's holds the detail.
      'error-log': null,
      discard: (
        <Row
          key="discard"
          glyph={<span className="box-border block h-[9px] w-[9px] rounded-[1.5px] border-[1.5px] border-ink-500/70" />}
          label={session.setup ? discardLabel(session.setup) : 'Discard'}
          hint={<AsksFirst />}
          onPress={() => setView('discard')}
        />
      ),
    }
    const quick = shape.items.filter((item) => item !== MOVE_ITEM && !DELIBERATE_ITEMS.has(item))
    const deliberate = shape.items.filter((item) => DELIBERATE_ITEMS.has(item))
    // 75d: Move to the main checkout between dividers of its own, after Pin and before Clear.
    const moves = shape.items.includes(MOVE_ITEM)
    const list = (
      <>
        {houston && (
          // `Feature - Houston` 88g: in a session the way in is here, never beside the composer.
          <>
            <Row
              glyph={<span className="text-ink-500/75"><HoustonGlyph size={17} /></span>}
              label="Houston"
              onPress={() => {
                onClose()
                openHouston()
              }}
            />
            <div className="mx-2.5 my-1.5 h-px bg-line/10" />
          </>
        )}
        {mediaCount > 0 && (
          // canvas 24g: Media first, with its own divider; absent without media (24h B).
          <>
            <Row
              glyph={<MediaGlyph />}
              label="Media"
              hint={<span className="text-ink-900/60">{mediaCount} ›</span>}
              onPress={() => {
                onClose()
                useMobile.getState().openMedia(id)
              }}
            />
            <div className="mx-2.5 my-1.5 h-px bg-line/10" />
          </>
        )}
        {quick.map((item) => rows[item])}
        {/* 79f ITS PLACE: a group of its own between Pin and Clear, so a copy never sits between two actions that change the session. */}
        <div className="mx-2.5 my-1.5 h-px bg-line/10" />
        <Row
          glyph={<span className="text-ink-500/75"><IdCardGlyph size="sheet" /></span>}
          label="Copy session ID"
          hint={<span className="text-ink-900/50">{shortSessionId(id)}</span>}
          onPress={copyId}
        />
        {moves && (
          <>
            <div className="mx-2.5 my-1.5 h-px bg-line/10" />
            {rows[MOVE_ITEM]}
          </>
        )}
        {(deliberate.length > 0 || shape.terminalNote) && <div className="mx-2.5 my-1.5 h-px bg-line/10" />}
        {deliberate.map((item) => rows[item])}
      </>
    )
    body = (
      <>
        {shape.inert ? (
          // canvas 10j MAC ASLEEP: one sentence above the inert items.
          <div className="mx-2.5 mb-2.5 mt-0.5 flex h-fit min-h-11 items-center gap-2.5 rounded-[12px] border border-dashed border-line/18 px-3 fs-13 text-ink-900/75">
            <span aria-hidden className="box-border block h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-ink-600/60" />
            {refused ?? `${macName ?? 'Your Mac'} is asleep — these wait for it`}
          </div>
        ) : (
          <div className={['truncate', SHEET_LABEL].join(' ')}>
            {shape.terminalNote ? `${title} · TERMINAL` : title}
          </div>
        )}
        {shape.inert ? (
          // canvas 10j MAC ASLEEP: the whole list at .4, nothing pressable.
          <fieldset disabled className="m-0 min-w-0 border-0 p-0 opacity-40">{list}</fieldset>
        ) : (
          list
        )}
        {shape.terminalNote && (
          // canvas 10j Terminal menu: where End and Clear live instead.
          <div className="flex gap-2.5 px-2.5 pb-1 pt-2.5 fs-12.5 leading-[1.5] text-pretty text-ink-900/70">
            <span className="mt-0.5 h-fit flex-none rounded-[4px] border border-line/20 px-1.5 py-0.5 font-mono fs-9 tracking-[0.12em]">
              READ-ONLY
            </span>
            {canTakeOver
              ? 'Started in Terminal — take it over to go on here.'
              : 'Started in Terminal — end or clear it there. Orbital only labels it.'}
          </div>
        )}
        {/* canvas 10i, 10j: the space above the home indicator; the terminal sheet leaves more. */}
        <div className={shape.terminalNote ? 'h-[30px]' : 'h-4'} />
      </>
    )
  }

  return (
    // An End on its way keeps the sheet, as the desktop's dialog does (63i ENDING…).
    <BottomSheet label={`${title} — session menu`} onDismiss={view === 'end' && busy ? ignore : onClose}>
      {body}
    </BottomSheet>
  )
}

const ignore = () => {}

/** canvas 10i: a 52 px menu row — the glyph in a 20 px column, the label, a mono hint at the end. */
function Row({ glyph, label, hint, onPress }: { glyph: ReactNode; label: string; hint?: ReactNode; onPress: () => void }) {
  return (
    <button
      type="button"
      onClick={onPress}
      className="flex h-13 w-full items-center gap-3 rounded-[10px] px-2.5 text-left fs-15 text-ink-100"
    >
      <span aria-hidden className="grid w-5 place-items-center text-center">{glyph}</span>
      <span className="flex-1">{label}</span>
      {hint && <span className="font-mono fs-11">{hint}</span>}
    </button>
  )
}

function AsksFirst() {
  return <span className="text-ink-900/50">asks first</span>
}

/** canvas 10i: the pin — a ring on a short stem. */
function PinGlyph() {
  return (
    <span className="relative block h-3.5 w-5">
      <span className="absolute left-[6.5px] top-0 box-border block h-[7px] w-[7px] rounded-full border-[1.5px] border-ink-500/75" />
      <span className="absolute left-[9.3px] top-[7px] block h-[7px] w-[1.4px] rounded-[1px] bg-ink-500/75" />
    </span>
  )
}

/** `Feature - Move session folder` 75d: a folder — its tab, its body, and an arrow into it. */
function FolderGlyph() {
  return (
    <span className="relative block h-[11px] w-[15px] text-ink-500/70">
      <span className="absolute left-0 top-0 block h-[3px] w-1.5 rounded-t-[1.5px] bg-current" />
      <span className="absolute left-0 top-0.5 box-border block h-[9px] w-[15px] rounded-[2px] border-[1.5px] border-current" />
      <span className="absolute left-[5px] top-[5px] block h-[1.5px] w-[5px] bg-current" />
      <span className="absolute left-1 top-[3.6px] box-border block size-[3px] rotate-45 border-b-[1.5px] border-l-[1.5px] border-current" />
    </span>
  )
}

/** canvas 24g: the media glyph — four 5px squares, 2px apart. */
function MediaGlyph() {
  return (
    <span className="grid grid-cols-[repeat(2,5px)] gap-0.5 text-ink-500/75">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="block h-[5px] w-[5px] rounded-[1.2px] bg-current" />
      ))}
    </span>
  )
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
