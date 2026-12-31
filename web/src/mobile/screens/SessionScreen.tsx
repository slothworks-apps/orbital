/*
 * SLOTS — where each feature of spec 2026-10-05-mobile-next lands on this
 * screen. Every slot takes `SlotProps` (`session/slot.ts`: the session and
 * whether the Mac sleeps) and reads anything else from the stores itself, so
 * a feature replaces its own file and never edits this one or the composer.
 * A tail piece also exports a key hook (`SlotKeyProps`, the session possibly
 * not yet there) that `TranscriptTail` folds into the transcript's footerKey.
 *
 *   slot                       file                              filled by
 *   header                     session/SessionHeader.tsx         89a: the title and what opens from it, the ring
 *   the title's sheet          details/SessionDetailsSheet.tsx   89c: checkout, context, model, mode, alert, actions
 *   header row 2, first        session/StateLine.tsx             F2 (words: stateWords.ts)
 *   header row 2, counters     session/Counter.tsx               89a, one form for all of them:
 *     harness, or the list     session/HarnessProgress.tsx, progress/ProgressReadout.tsx
 *     subagents and tasks      session/MoonsChip.tsx
 *     notes                    notes/NotesSheet.tsx              its sheet, and a save row opening it (77e)
 *     members of a crew        crew/MembersChip.tsx              89g; the crew's requests stand above the composer (86h)
 *   transcript tail            session/TranscriptTail.tsx        F2: GateCard, LimitNotice, MenuOutcome, divider
 *     gate card + its key      session/GateCard.tsx              T1.1, T1.3 (thumbnails: harness/GateThumbs.tsx)
 *     limit notice + its key   session/LimitNotice.tsx           T5.1
 *     ✓ after End / Clear      menu/MenuOutcome.tsx              T4.1
 *   harness rows               session/harnessRows.ts            F2 (T1.3 adds the cached copy)
 *   progress list rows         progress/progressRows.ts          67g, the desktop's rows (67d)
 *   tool rows: chips, images   session/TranscriptChip.tsx        Z1, through `PhoneToolRowContext`
 *   path and image presses     files/open.ts (`installFileOpen`) T2.1
 *   composer focus + hint      `focusComposer` (state)           T1.1 calls it on Reopen
 *   worktree cleanup row       where/WorktreeCleanup.tsx         under an ended session's tail (canvas 63g)
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { isReadOnly, tagColor, type BackgroundTask, type ChatMessage, type Subagent } from '../../lib/types'
import { SetupBlock, SetupPending, SetupQueue } from '../../panels/SetupBlock'
import { setupTranscript } from '../../lib/setup'
import { startWithoutWorktreeOnPhone } from '../menu/withoutWorktree'
import { GLINT_ACCENT_HUE } from '../../ui/TopGlint'
import { ReplyMediaSession } from '../../panels/ReplyMedia'
import { PhoneToolRowContext } from '../../panels/ToolRow'
import { QuestionCardPhoneContext } from '../../panels/QuestionCard'
import { LoginNoticeContext } from '../../panels/LoginNotice'
import { TranscriptView } from '../../panels/TranscriptView'
import { withUnreadableHistory } from '../../lib/unreadableHistory'
import type { ViewMaximise } from '../../panels/ViewRow'
import { viewMediaId } from '@orbital/shared/media'
import { useMedia } from '../../store/media'
import { useOrbital } from '../../store/store'
import { useSessionModels } from '../../store/useProviders'
import { isKnownProvider } from '@orbital/shared/providers'
import { UnknownProviderScreen } from './UnknownProviderScreen'
import { notificationId } from '../notify'
import { readTranscriptCache } from '../platform/cache'
import { removeDeliveredNotification } from '../platform/localNotify'
import { SessionHeader } from '../session/SessionHeader'
import { ContextReportSheetHost } from '../session/ContextReportSheet'
import { useHarnessRows } from '../session/harnessRows'
import { ProgressSheetHost } from '../progress/ProgressSheet'
import { NotesSheetHost, openNotesSheet } from '../notes/NotesSheet'
import { alertNotificationId } from '../alert/ring'
import { NoteRowPhoneContext } from '../../panels/NoteTranscriptRow'
import { useProgressRows } from '../progress/progressRows'
import { usePhoneToolRow } from '../session/TranscriptChip'
import { TranscriptTail, useLiveHookRow, useTranscriptTailKey } from '../session/TranscriptTail'
import { keepsSelection, useMobile } from '../state'
import { sessionReady } from '../deviceList'
import { useSessionAsleep, useSessionReady } from '../useDevice'
import { clientRef } from '../transport/clientRef'
import { MobileScreen, SheetPresence } from '../ui'
import { WorktreeCleanupRow, WorktreeCleanupSheet, useWorktreeCleanup } from '../where/WorktreeCleanup'
import { phoneLoginSurface } from '../session/loginSurface'
import { SessionComposer } from './SessionComposer'
import { pendingProposals, withoutCrew } from '../../lib/crew'
import { CrewTalkProvider, type CrewTalk } from '../../panels/crew/parts'
import { CrewQueue } from '../../panels/crew/CrewQueue'
import { ProposalCard } from '../../panels/crew/ProposalCard'
import { landsOn } from '../crew/model'
import { useCrewRows, usePhoneCrew } from '../crew/usePhoneCrew'
import { primaryTag } from '../../lib/primaryTag'

const EMPTY: ChatMessage[] = []
const NO_SUBAGENTS: Subagent[] = []
const NO_TASKS: BackgroundTask[] = []

/** 9b (spec § 5, § 6.1): one session's transcript and its composer. */
export function SessionScreen() {
  const id = useMobile((s) => s.sessionId)
  const unknown = useOrbital((s) => id !== null && s.sessions[id] !== undefined && !isKnownProvider(s.sessions[id].provider))
  // A member of a crew is not written to: a notice, a link or a mention that names one opens its
  // lead. Not known until its row is read, so this may come a moment after the screen.
  const lead = useOrbital((s) => (id && s.sessions[id] ? landsOn(s.sessions[id]) : id))
  useEffect(() => {
    if (lead && lead !== id) useMobile.getState().openSession(lead)
  }, [lead, id])
  if (!id || lead !== id) return null
  return unknown ? <UnknownProviderScreen key={id} id={id} /> : <SessionView key={id} id={id} />
}

function SessionView({ id }: { id: string }) {
  const whole = useOrbital((s) => s.sessions[id])
  // The screen is the lead's own: what the rest of its crew does is the chip's to say (canvas `Feature - Crew` 86h).
  const session = useMemo(() => (whole ? withoutCrew(whole) : undefined), [whole])
  const crew = usePhoneCrew(whole)
  const messages = useOrbital((s) => s.transcripts[id] ?? EMPTY)
  const models = useSessionModels(session)
  const pendingDecisionId = useOrbital((s) => s.pendingDecisions[id]?.id)
  const tag = useOrbital((s) => (session ? primaryTag(session.tagIds, s.tags) : undefined))
  const select = useOrbital((s) => s.select)
  const loadOlder = useOrbital((s) => s.loadOlder)
  const ready = useSessionReady(id)
  // Its own device asleep: every other device's sessions work as usual (canvas 50j).
  const offline = useSessionAsleep(id)
  const goBack = useMobile((s) => s.goBack)
  const openSubagent = useMobile((s) => s.openSubagent)
  const openTask = useMobile((s) => s.openTask)
  const [exhausted, setExhausted] = useState(false)
  // The lost-login notice on the phone (`phoneLoginSurface`); its code field
  // hides the composer while it has the keyboard.
  const [codeFocused, setCodeFocused] = useState(false)
  const loginSurface = useMemo(() => phoneLoginSurface(setCodeFocused), [])

  // Open: from the cache while the Mac is away, over the tunnel when it is
  // not (spec § 4). Seated as loaded, so the reconnect's resync replaces it
  // with the Mac's page rather than prepending to it.
  useEffect(() => {
    let live = true
    void (async () => {
      const deviceId = useOrbital.getState().sessions[id]?.machine?.id ?? null
      if (!sessionReady(useMobile.getState(), deviceId)) {
        const cached = await readTranscriptCache(id)
        if (live && cached && !useOrbital.getState().historyLoaded[id]) {
          useOrbital.setState((s) => ({
            transcripts: { ...s.transcripts, [id]: cached.value },
            historyLoaded: { ...s.historyLoaded, [id]: true },
          }))
        }
      }
      if (live) await select(id)
    })()
    clientRef.seen(id)
    // Its notification, if the shade still holds one, has been read now.
    void removeDeliveredNotification(notificationId(id))
    void removeDeliveredNotification(alertNotificationId(id))
    return () => {
      live = false
      // A subagent, a task or a file pushed over this session keeps it selected:
      // the store would otherwise close the very view being opened (spec
      // 2026-10-05-mobile-next § 3).
      if (keepsSelection(useMobile.getState(), id)) return
      // Leaving drops the held transcript (the store's own rule), so coming back reads the file again.
      useOrbital.setState((s) => (s.ui.selectedId === id ? { ui: { ...s.ui, selectedId: null } } : s))
    }
  }, [id, select])

  // Pages of TRANSCRIPT_PAGE_SIZE, "older" as the reader nears the top.
  const handleLoadOlder = useCallback(async () => {
    const added = await loadOlder(id)
    if (added === null) return null
    if (added.length === 0) setExhausted(true)
    return added.length
  }, [loadOlder, id])

  const own = useCrewRows(id, crew, messages, exhausted)
  const rows = useProgressRows(session, useHarnessRows(session, own, exhausted, ready))
  const proposals = pendingProposals(crew)
  const openMember = useMobile((s) => s.openMember)
  const talk = useMemo<CrewTalk>(() => ({ leadId: id, parent: null, openMember: (memberId) => openMember({ leadId: id, memberId }) }), [id, openMember])
  const unreadable = useOrbital((s) => s.historyUnavailable?.[id])
  const shown = useMemo(() => withUnreadableHistory(rows, unreadable), [rows, unreadable])

  // A transcript chip opens its subagent or task over this session (canvas
  // 10g); a moon without a `toolUseId` has no transcript to open.
  const handleOpenSubagent = useCallback(
    (agent: Subagent) => {
      if (agent.toolUseId) openSubagent({ sessionId: id, toolUseId: agent.toolUseId })
    },
    [openSubagent, id],
  )
  const handleOpenTask = useCallback((task: BackgroundTask) => openTask({ sessionId: id, taskId: task.id }), [openTask, id])
  // ⤢ on a generated view (canvas `Feature - Views` 69e): the media viewer on
  // its item, which pages on through the session's media. A view shown a
  // moment ago may not be in the list held yet, so the list is asked first.
  const openFile = useMobile((s) => s.openFile)
  const handleMaximiseView = useCallback(
    (view: ViewMaximise) => {
      const mediaId = viewMediaId(view.viewId)
      const open = () => openFile({ sessionId: id, path: null, line: null, messageId: view.messageId, mediaId })
      if (useMedia.getState().lists[id]?.some((m) => m.id === mediaId)) open()
      else void useMedia.getState().load(id).then(open)
    },
    [openFile, id],
  )

  // Removing the session's worktree (canvas 63g CLEANUP): one read for the row and its sheet.
  const cleanup = useWorktreeCleanup(session, offline)
  const tailKey = `${useTranscriptTailKey({ session, offline })}|${cleanup.tailKey}|${proposals.map((p) => p.id).join()}`
  const { liveRow, isWaiting, waitCaption } = useLiveHookRow({ session, offline })

  // ↩ Show in chat from the media viewer (canvas 24g): page back to the message and scroll to it.
  const jump = useMedia((s) => (s.jump?.sessionId === id ? s.jump : null))
  const jumpTo = useMemo(
    () => (jump ? { messageId: jump.messageId, onDone: () => useMedia.getState().endJump(jump.seq) } : undefined),
    [jump],
  )

  // A worktree launch (spec 2026-11-09-worktree-setup-in-background-design;
  // canvas 66d): before it starts, its prompt, the block and its queue from
  // `setup`; after, the block under the first turn, and messages still
  // waiting for the first turn to end as queued turns at the bottom.
  const { setup, pending, setupQueued, footerKey: setupKey } = setupTranscript(session)

  const tagHue = tag ? tagColor(tag.hue) : 'var(--state-neutral)'
  const phoneRows = usePhoneToolRow(id, tagHue, offline)
  const header = <SessionHeader session={session} whole={whole} offline={offline} onBack={() => goBack()} />

  const footer = whole && !codeFocused && (
    <>
      {crew && (
        <QuestionCardPhoneContext.Provider value>
          <CrewQueue session={whole} crew={crew} offline={offline} className="px-3 pb-2" />
        </QuestionCardPhoneContext.Provider>
      )}
      <SessionComposer id={id} />
    </>
  )

  return (
    // No footer until the row exists: 9d opens a session before its upsert lands,
    // and a footer then would flash the terminal line.
    // While the sign-in code field has the keyboard, the composer steps aside
    // so Submit sits above it (spec 2026-10-21-log-in-from-orbital-design § 6).
    <MobileScreen header={header} footer={footer} scroll={false}>
      <CrewTalkProvider value={talk}>
      <LoginNoticeContext.Provider value={loginSurface}>
      {/* The phone's tool rows: 10g's chips, 10d's wide image results. */}
      <PhoneToolRowContext.Provider value={phoneRows}>
      {/* Question cards in their phone form (canvas 9i). */}
      <QuestionCardPhoneContext.Provider value>
      {/* Note rows in their phone form (77e): a tap opens the notes sheet at the note. */}
      <NoteRowPhoneContext.Provider value={openNotesSheet}>
      {/* Reply thumbnails read named files through this session (canvas 24f A, 24g). */}
      <ReplyMediaSession.Provider value={id}>
      <TranscriptView
        messages={pending ? EMPTY : shown}
        afterFirstTurn={setup && !pending ? <SetupBlock sessionId={id} setup={setup} surface="phone" /> : undefined}
        jumpTo={jumpTo}
        isWorking={!offline && session?.status === 'working'}
        models={models}
        resetKey={id}
        sessionId={id}
        surface="phone"
        // The parked tool call is lifted out of its run and drawn as its card (§ 6.3).
        pendingDecisionId={pendingDecisionId}
        onLoadOlder={ready ? handleLoadOlder : undefined}
        exhausted={exhausted}
        // An Orbital session's cards answer; a terminal session's say where to (§ 6.3).
        readOnly={session ? isReadOnly(session) : true}
        // Its device asleep or refusing this app: a waiting card cannot be answered from here.
        offline={offline}
        subagents={session?.subagents ?? NO_SUBAGENTS}
        onOpenSubagent={handleOpenSubagent}
        backgroundTasks={session?.backgroundTasks ?? NO_TASKS}
        onOpenTaskOutput={handleOpenTask}
        onMaximiseView={handleMaximiseView}
        footer={
          session ? (
            <>
              {pending && setup && (
                <SetupPending
                  sessionId={id}
                  setup={setup}
                  hue={tag?.hue ?? GLINT_ACCENT_HUE}
                  surface="phone"
                  onWithoutWorktree={() => startWithoutWorktreeOnPhone(id)}
                />
              )}
              {crew && proposals.map((p) => (
                <ProposalCard key={p.id} leadId={id} crew={crew} proposal={p} readOnly={offline || session.status === 'ended'} />
              ))}
              <TranscriptTail session={session} offline={offline} />
              {setupQueued && <SetupQueue setup={setupQueued} hue={tag?.hue ?? GLINT_ACCENT_HUE} surface="phone" />}
              {cleanup.shown && <WorktreeCleanupRow cleanup={cleanup} className="my-3" />}
            </>
          ) : undefined
        }
        footerKey={setupKey ? `${setupKey}|${tailKey}` : tailKey}
        liveRow={liveRow}
        isWaiting={isWaiting}
        waitCaption={waitCaption}
      />
      </ReplyMediaSession.Provider>
      </NoteRowPhoneContext.Provider>
      </QuestionCardPhoneContext.Provider>
      </PhoneToolRowContext.Provider>
      </LoginNoticeContext.Provider>
      </CrewTalkProvider>
      <SheetPresence>{cleanup.sheet && <WorktreeCleanupSheet cleanup={cleanup} />}</SheetPresence>
      {session && <ProgressSheetHost session={session} />}
      {session && <NotesSheetHost session={session} />}
      <ContextReportSheetHost sessionId={id} />
    </MobileScreen>
  )
}
