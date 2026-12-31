import { sessionHas } from '@orbital/shared/providers'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { recordedFailureFor, useOrbital } from '../store/store'
import type { BackgroundTask, ChatMessage, HarnessEvent, SessionHarness, Subagent } from '../lib/types'
import { harnessEnabled } from '../lib/experimental'
import { withHarnessRows } from '../lib/harnessSession'
import { withProgressRows } from '../lib/progressList'
import { useProgressFold, useProgressFrozen } from '../lib/useProgressList'
import { readHarnessOnce } from './HarnessPill'
import { Button } from '../ui/Button'
import { ownStatus, pendingProposals, withCrewRows } from '../lib/crew'
import { useCrew, useCrewStore } from '../store/crew'
import { CrewTalkProvider, type CrewTalk } from './crew/parts'
import { ProposalCard } from './crew/ProposalCard'
import { TranscriptView, pairMessages, type ScrollObserverFactory } from './TranscriptView'
import { CompactingBlock } from './CompactionMark'
import { LimitWaitNotice } from './LimitWaitNotice'
import { HookNotice, HookWaitCaption, waitedFor } from './HookNotice'
import { waitingBehind } from '../lib/hookWait'
import { compactingOf } from '../lib/compaction'
import { machineOffline } from '../lib/devices'
import { contextWindowFor } from '../lib/models'
import { useSessionModels } from '../store/useProviders'
import { useCompactionUi } from '../store/compaction'
import { useMedia } from '../store/media'
import { ReplyMediaSession } from './ReplyMedia'
import { pickRewindTarget, useRewindUi } from '../store/rewind'
import { sessionProviderName } from '../lib/providers'
import { rewindTargetIds } from '../lib/rewind'
import { PREVIEW_STALE, previewed } from '../lib/transcriptPreviews'
import { MoonLoader } from '../ui/MoonLoader'
import { withUnreadableHistory } from '../lib/unreadableHistory'
import { setupTranscript } from '../lib/setup'
import { SetupBlock, SetupPending, SetupQueue } from './SetupBlock'

/** Stable empty array — a fresh `[]` fallback on every selector call would
 * defeat `useShallow`'s equality check and re-render on every store tick. */
const NO_SUBAGENTS: Subagent[] = []
const NO_TASKS: BackgroundTask[] = []
const NO_EVENTS: HarnessEvent[] = []
const NO_MESSAGES: ChatMessage[] = []

/** Puts the caret in the session's composer, when it has one. */
function focusComposer() {
  document.querySelector<HTMLElement>('[data-composer-field]')?.focus()
}

export { pairMessages, groupToolRuns, insertModelDividers, summarizeToolRun } from './TranscriptView'
export type { TranscriptItem, TranscriptGroup } from './TranscriptView'

/**
 * The most recent tool call still awaiting its result — i.e. what's
 * mid-edit right now — or `undefined` if nothing is running. Reuses
 * `pairMessages` (built for `Transcript`'s own rendering) rather than
 * re-deriving the tool_use/tool_result pairing logic, so `StopDialog` can
 * show the same "what's running" row the transcript itself would.
 */
export function openToolUse(messages: ChatMessage[]): ChatMessage | undefined {
  const items = pairMessages(messages)
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (item.kind === 'tool' && !item.toolResult) return item.toolUse
  }
  return undefined
}

export interface TranscriptProps {
  sessionId: string
  /** Injectable observer for the infinite scroll's sentinel (tests). */
  observerFactory?: ScrollObserverFactory
}

/**
 * Store wiring for a session's transcript: reads the session's messages,
 * status and error state out of the store and hands them to `TranscriptView`
 * for rendering. `TranscriptView` owns everything generic over a message
 * array (pairing, folding, scroll anchoring); this component owns
 * everything that requires knowing this is a *session* — fetching its older
 * history and the SDK-crash error banner.
 */
export function Transcript({ sessionId, observerFactory }: TranscriptProps) {
  const held = useOrbital(useShallow((s) => s.transcripts[sessionId] ?? []))
  // Until the history is seated, what the session showed when it was left
  // (spec 2026-12-30-transcript-previews-design).
  const preview = useOrbital((s) => (s.historyLoaded[sessionId] ? undefined : s.transcriptPreviews[sessionId]))
  const loading = useOrbital((s) => s.historyLoading === sessionId)
  const seated = useOrbital((s) => Boolean(s.historyLoaded[sessionId]))
  const unreadable = useOrbital((s) => s.historyUnavailable?.[sessionId])
  // The device's name while its history could not be read (`historyUnkept`).
  const unkeptFrom = useOrbital((s) =>
    s.historyUnkept?.[sessionId] ? (s.sessions[sessionId]?.machine?.name ?? null) : null,
  )
  // Still a preview with no read under way: the read failed, and the rows
  // must not pass for the conversation as it is now.
  const gap = !preview || loading
    ? undefined
    : unreadable ?? (unkeptFrom !== null ? `Nothing newer from ${unkeptFrom} is kept here yet.` : PREVIEW_STALE)
  const messages = useMemo(() => (preview ? previewed(preview, held, gap) : held), [preview, held, gap])
  const loadOlder = useOrbital((s) => s.loadOlder)
  // Drives 1b's blinking caret on the turn that's still being written.
  const isWorking = useOrbital((s) => {
    const x = s.sessions[sessionId]
    return x !== undefined && ownStatus(x) === 'working'
  })
  // SDK process crash error state (spec § Error states): set by the store
  // when this session went `working` -> `ended` without a `turn_result` in
  // between. See `store.ts`'s `turnResultSeen` bookkeeping.
  const hasError = useOrbital((s) => Boolean(s.transcriptErrors[sessionId]))
  // What replaces the guess: the session's most recent row in the shared
  // error log. When there is one it carries the real reason, and — because
  // it comes from the database rather than from a live WS transition — it
  // survives a reload, which `transcriptErrors` never did. Returns an
  // element of the array, so the reference is stable between renders.
  const recorded = useOrbital((s) => recordedFailureFor(s, sessionId))
  const setDialog = useOrbital((s) => s.setDialog)
  // The id of the tool call this session is parked on, so the row for it is
  // lifted out of the folding rules and drawn as a card. Read here rather than
  // inside the card, because grouping is what has to know — and read here
  // rather than in `TranscriptView`, because a pending decision belongs to a
  // session and the view does not know what a session is.
  const pendingDecisionId = useOrbital((s) => s.pendingDecisions[sessionId]?.id)
  // The session's own subagents, ended ones included once `select` has read
  // its history (`loadSessionHistory`), for the `Agent`/`Task` row's `OPEN →`
  // control (spec § 5, canvas 11a) — `TranscriptView` joins each row against
  // this by `toolUseId`, `ToolRow`'s own doc has the reasoning.
  const subagents = useOrbital(useShallow((s) => s.sessions[sessionId]?.subagents ?? NO_SUBAGENTS))
  const openSubagent = useOrbital((s) => s.openSubagent)
  const handleOpenSubagent = useCallback(
    (subagent: Subagent) => {
      void openSubagent(sessionId, subagent)
    },
    [openSubagent, sessionId]
  )
  // And its background tasks, for a background `Bash` or `Monitor` row's
  // `OUTPUT →` (spec 2026-09-28-background-tasks-design § 3).
  const backgroundTasks = useOrbital(useShallow((s) => s.sessions[sessionId]?.backgroundTasks ?? NO_TASKS))
  const openTaskOutput = useOrbital((s) => s.openTaskOutput)
  const handleOpenTaskOutput = useCallback(
    (task: BackgroundTask) => {
      void openTaskOutput(sessionId, task.id)
    },
    [openTaskOutput, sessionId]
  )

  const [exhausted, setExhausted] = useState(false)
  // Context compaction (spec 2026-09-28-context-compaction-design): what the
  // marks draw against, and the live block while one runs.
  const session = useOrbital((s) => s.sessions[sessionId])
  // Names the divider's raw ids through the catalog (see modelNameForId) —
  // insertModelDividers itself stays catalog-free, carrying only raw ids.
  const models = useSessionModels(session)
  const tags = useOrbital(useShallow((s) => s.tags))
  const contextWindows = useOrbital(useShallow((s) => s.contextWindows))
  const setComposerDraft = useOrbital((s) => s.setComposerDraft)
  const reveal = useCompactionUi((s) => s.reveal === sessionId)
  const setReveal = useCompactionUi((s) => s.setReveal)
  const compacting = session ? compactingOf(session) : null
  const limitWait = session?.limitWait ?? null
  // What runs that no message shows — a hook (spec
  // 2026-10-31-message-beats-stop-hook-design). Only while the session
  // works: nothing runs otherwise, whatever end this tab missed. Not while
  // its device is offline either, as on the phone: the end would go unheard.
  const liveNotice = useOrbital((s) => {
    const x = s.sessions[sessionId]
    return x && ownStatus(x) === 'working' && !machineOffline(x, s.remote?.group?.members) ? s.liveNotices[sessionId] : undefined
  })
  const contextWindow = session ? contextWindowFor(session, models, contextWindows) : null
  // The session's one tag, as the map and the header pick it.
  const hue =
    (session && (tags.find((t) => session.tagIds.includes(t.id)) ?? tags.find((t) => t.is_default === 1))?.hue) ??
    undefined
  const live = session?.source === 'web' && session.status !== 'ended'
  const canCompact = session ? sessionHas(session, 'compact') : true
  const handleCompactAgain = useCallback(() => {
    setComposerDraft(sessionId, '/compact')
    document.querySelector<HTMLElement>('[data-composer-field]')?.focus()
  }, [setComposerDraft, sessionId])
  const handleRevealed = useCallback(() => setReveal(null), [setReveal])
  const compaction = useMemo(
    () => ({
      terminal: session?.source === 'terminal',
      contextWindow,
      hue: hue ?? 205,
      onCompactAgain: live && canCompact ? handleCompactAgain : undefined,
      reveal,
      onRevealed: handleRevealed,
    }),
    [session?.source, contextWindow, hue, live, canCompact, handleCompactAgain, reveal, handleRevealed],
  )

  // Rewind (spec 2026-09-29-rewind-design): pick mode, the pick held while
  // the stop dialog asks, and the pending rewind's end marker.
  const picking = useRewindUi((s) => s.pick === sessionId)
  const picked = useRewindUi((s) => (s.picked?.sessionId === sessionId ? s.picked : null))
  const sending = useOrbital((s) => Boolean(s.rewindSending[sessionId]))
  const pendingHidden = !sending ? (session?.rewindPending?.hiddenCount ?? null) : null
  const targets = useMemo(
    // None in a preview: a rewind counts and cuts the seated history.
    () => ((picking || picked) && !preview ? rewindTargetIds(messages) : null),
    [picking, picked, preview, messages],
  )
  const handlePick = useCallback(
    (message: ChatMessage, hiddenCount: number) => pickRewindTarget(sessionId, message, hiddenCount),
    [sessionId],
  )
  const rewind = useMemo(
    () =>
      targets
        ? { targets, pickedId: picked?.messageId ?? null, onPick: picked ? undefined : handlePick }
        : undefined,
    [targets, picked, handlePick],
  )

  // The harness in the transcript (canvas 30b): Orbital's messages and the
  // log's events as dashed ◆ rows. The log is read with the harness and paged
  // back as far as the transcript held reaches.
  const harnessOn = useOrbital((s) => harnessEnabled(s.settings))
  const harness = useOrbital((s) => s.harnesses[sessionId])
  const removedHarness = useOrbital((s) => s.harnessRemoved[sessionId])
  const harnessEvents = useOrbital((s) => s.harnessEvents[sessionId] ?? NO_EVENTS)
  const moreEvents = useOrbital((s) => Boolean(s.harnessEventsMore[sessionId]))
  useEffect(() => {
    if (harnessOn && harness === undefined) readHarnessOnce(sessionId)
  }, [harnessOn, harness, sessionId])
  const since = useMemo(() => {
    if (exhausted) return null
    const first = messages.find((m) => m.timestamp)
    return first?.timestamp ? Date.parse(first.timestamp) : null
  }, [messages, exhausted])
  const oldestEventAt = harnessEvents.length > 0 ? harnessEvents[harnessEvents.length - 1].at : null
  useEffect(() => {
    if (moreEvents && oldestEventAt !== null && (since === null || oldestEventAt > since)) {
      void useOrbital.getState().loadOlderHarnessEvents(sessionId)
    }
  }, [moreEvents, oldestEventAt, since, sessionId])
  // The progress list in the transcript (canvas 67d): its tool's calls as
  // dashed rows, state changes as nothing, and the freeze where a harness
  // took over.
  const progress = useProgressFold(sessionId)
  const { frozenAt } = useProgressFrozen(sessionId)
  // The crew it leads, or asks to lead (canvas `Feature - Crew` 86d): what was
  // answered as lines where it happened, what still waits as the last row.
  const crew = useCrew(session)
  const answers = useCrewStore((s) => s.answers[sessionId])
  const proposals = pendingProposals(crew)
  const talk = useMemo<CrewTalk>(
    () => ({ leadId: sessionId, parent: null, openMember: (memberId) => useOrbital.getState().openCrew(sessionId, { memberId }) }),
    [sessionId],
  )
  const shown = useMemo(() => {
    const harnesses = [harness, removedHarness].filter((h): h is SessionHarness => h != null)
    const own = crew ? withCrewRows(messages, crew.proposals, answers ?? [], since) : messages
    return withUnreadableHistory(withProgressRows(withHarnessRows(own, harnessEvents, harnesses, since), progress, frozenAt), preview ? undefined : unreadable)
  }, [messages, crew, answers, harnessEvents, harness, removedHarness, since, progress, frozenAt, preview, unreadable])
  const openProgress = useCallback(() => {
    // Beside, not toggled: a second press leaves it open.
    if (useOrbital.getState().progressPanel?.sessionId !== sessionId) useOrbital.getState().openProgress(sessionId)
  }, [sessionId])

  // `TranscriptView` resets its own windowing/scroll state off `resetKey`,
  // but "exhausted" is this session's pagination state, not the view's, so
  // it resets here, off the same switch.
  useLayoutEffect(() => {
    setExhausted(false)
  }, [sessionId])

  // Fetches the next page and reports back how many messages it added, so
  // `TranscriptView` can grow its visible window by exactly that many
  // (bounded growth — one scroll to the top reveals that page, not the whole
  // backlog). `loadOlder` itself prepends the fetched messages into the
  // store, which is what actually grows `messages` above. An empty page ends
  // the paging for this session; a failed one (`null`) does not, so the next
  // scroll up tries again. The view guards against overlapping calls.
  const handleLoadOlder = useCallback(async () => {
    const added = await loadOlder(sessionId)
    if (added === null) return null
    if (added.length === 0) setExhausted(true)
    return added.length
  }, [loadOlder, sessionId])

  // Show in transcript from the media view (spec
  // 2026-10-09-session-media-design § Show in transcript).
  const jump = useMedia((s) => (s.jump?.sessionId === sessionId ? s.jump : null))
  const jumpTo = useMemo(
    () =>
      jump
        ? { messageId: jump.messageId, onDone: () => useMedia.getState().endJump(jump.seq) }
        : undefined,
    [jump],
  )

  // A worktree launch (spec 2026-11-09-worktree-setup-in-background-design):
  // before it starts the transcript is its prompt, its setup block and its
  // queue, all from `setup`; after, the block stays under the first turn.
  // Started, with messages still waiting for the first turn to end, they
  // stay queued turns at the bottom until the server sends each.
  const { setup, pending, setupQueued, footerKey: setupKey } = setupTranscript(session)

  // An offline device whose history was never read while it was up: one
  // quiet line where the transcript would be, never an error. Its styling is
  // not on the canvas (50a–50k draw no such line).
  if (unkeptFrom !== null && messages.length === 0) {
    return (
      <div
        data-history-unkept
        className="flex h-full items-center justify-center px-[22px] text-center font-mono fs-11 text-ink-900/55"
      >
        Nothing from {unkeptFrom} is kept here yet.
      </div>
    )
  }

  return (
    // Reply thumbnails read named files through this session (24f A).
    <CrewTalkProvider value={talk}>
    <ReplyMediaSession.Provider value={sessionId}>
    <div className="relative h-full">
    {/* Nothing to draw yet: the moon, which waits `LOADER_DELAY_MS` before it
        shows, so an ordinary open never flashes it. Keyed, so that the wait
        starts over for each session. Over the view, whose footer still shows. */}
    {loading && shown.length === 0 && !setup && (
      <div key={sessionId} role="status" aria-label="Loading the conversation" className="pointer-events-none absolute inset-0">
        <MoonLoader size="viewer" />
      </div>
    )}
    <TranscriptView
      seated={seated}
      messages={pending ? NO_MESSAGES : shown}
      afterFirstTurn={setup && !pending ? <SetupBlock sessionId={sessionId} setup={setup} /> : undefined}
      jumpTo={jumpTo}
      isWorking={isWorking}
      models={models}
      resetKey={sessionId}
      sessionId={sessionId}
      pendingDecisionId={pendingDecisionId}
      // A preview has no cursor to page from: the store holds none of it.
      onLoadOlder={preview ? undefined : handleLoadOlder}
      exhausted={exhausted}
      observerFactory={observerFactory}
      subagents={subagents}
      onOpenSubagent={handleOpenSubagent}
      backgroundTasks={backgroundTasks}
      onOpenTaskOutput={handleOpenTaskOutput}
      onOpenProgressList={openProgress}
      compaction={compaction}
      rewind={rewind}
      // Back at the bottom, the next thing to do is usually to reply (canvas
      // `Feature - Jump to bottom` 43e, Triggers). A terminal session has no
      // field, and then nothing moves.
      onJump={focusComposer}
      liveRow={<HookNotice sessionId={sessionId} message={liveNotice} />}
      isWaiting={waitingBehind(liveNotice)}
      waitCaption={liveNotice ? (count) => <HookWaitCaption hook={waitedFor(liveNotice)} count={count} /> : undefined}
      footerKey={
        setupKey ??
        (compacting
          ? 'compacting'
          : pendingHidden !== null
            ? 'rewind-pending'
            : limitWait
              ? `limit-wait:${limitWait.queued.length}`
              : proposals.length > 0
                ? `crew:${proposals.map((p) => p.id).join()}`
              : liveNotice
                ? `live-notice:${liveNotice.id}:${liveNotice.text}`
                : undefined)
      }
      footer={
        <>
          {pending && setup && <SetupPending sessionId={sessionId} setup={setup} hue={hue ?? 205} />}
          {pendingHidden !== null && (
            // Canvas 27a/27c: where the transcript ends while a rewind is
            // pending — dashed, because nothing is final yet.
            <div
              data-rewind-pending
              className="flex shrink-0 items-center gap-2.5 whitespace-nowrap py-1 font-mono fs-9.5 tracking-[0.14em] text-ink-500/75"
            >
              <span aria-hidden className="flex-1 border-t border-dashed border-line/30" />
              {pendingHidden} HIDDEN · BACK ON CANCEL
              <span aria-hidden className="flex-1 border-t border-dashed border-line/30" />
            </div>
          )}
          {compacting && (
            <CompactingBlock
              startedAt={compacting.startedAt}
              trigger={compacting.trigger}
              preTokens={session?.contextUsedTokens ?? null}
              contextWindow={contextWindow}
              providerName={sessionProviderName(session ?? {})}
            />
          )}
          {(recorded || hasError) && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 font-mono fs-12 leading-(--text-xs--line-height) text-red-300"
            >
              <span aria-hidden>⚠</span>
              {/* The heuristic stays underneath as the fallback: a CLI that exits
                  non-zero without the generator throwing records nothing, and for
                  that case the generic sentence is still the honest answer. */}
              <span className="min-w-0 flex-1 break-words">
                {recorded
                  ? recorded.message
                  : 'Session ended unexpectedly — the assistant process may have crashed.'}
              </span>
              {recorded && (
                <Button variant="ghost" size="sm" onClick={() => setDialog('errors')}>
                  Detail
                </Button>
              )}
            </div>
          )}
          {crew && proposals.map((p) => <ProposalCard key={p.id} leadId={sessionId} crew={crew} proposal={p} readOnly={!live} />)}
          {setupQueued && <SetupQueue setup={setupQueued} hue={hue ?? 205} />}
          {/* Always last, under the agent's final message (31d). */}
          {limitWait && <LimitWaitNotice sessionId={sessionId} wait={limitWait} hue={hue ?? 205} />}
        </>
      }
    />
    </div>
    </ReplyMediaSession.Provider>
    </CrewTalkProvider>
  )
}
