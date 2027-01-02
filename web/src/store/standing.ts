import { useEffect } from 'react'
import { create } from 'zustand'
import {
  STANDING_TOPIC, type StandingAgent, type StandingDraft, type StandingProposal, type StandingResult, type StandingView,
} from '@orbital/shared/standing'
import { api, ApiError } from '../lib/api'
import { recordError, reportError } from '../lib/errors'
import { getSocket } from '../lib/socket'
import { standingEnabled } from '../lib/standing'
import { useOrbital } from './store'

/** What goes out on the `standing` topic (`StandingFrame` on the server). */
type StandingEvent =
  | { event: 'upsert'; agent: StandingAgent }
  | { event: 'remove'; id: string }
  | { event: 'result'; agent: StandingAgent; result: StandingResult }
  | { event: 'proposal'; proposal: StandingProposal }

/** The standing agents of this device, and the one that is open in the detail panel's place. */
interface StandingState {
  agents: StandingAgent[]
  openId: string | null
  view: StandingView | null
  /** What was new when it was opened: opening it is what makes it old. */
  since: (StandingAgent['since'] & { at: number }) | null
  /** The round whose conversation is read. */
  roundId: string | null
  /** By id; null for one this device does not hold. */
  proposals: Record<string, StandingProposal | null>
}

const CLOSED = { openId: null, view: null, since: null, roundId: null }

export const useStanding = create<StandingState>(() => ({ agents: [], ...CLOSED, proposals: {} }))
const set = useStanding.setState
const get = useStanding.getState

/** A refusal's own sentence, which is written for the user. */
function refusalOf(err: unknown, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback
  try {
    const { message } = JSON.parse(err.message) as { message?: unknown }
    return typeof message === 'string' ? message : fallback
  } catch {
    return fallback
  }
}

/** Runs what the user asked for; what went wrong is said in the toast. */
async function act(failed: string, run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    return true
  } catch (err) {
    reportError(err, failed)
    return false
  }
}

const putAgent = (agent: StandingAgent): void => set((s) => ({
  agents: s.agents.some((a) => a.id === agent.id) ? s.agents.map((a) => (a.id === agent.id ? agent : a)) : [...s.agents, agent],
  ...(s.view?.agent.id === agent.id ? { view: { ...s.view, agent } } : {}),
}))

/** Reads the open agent again: the newest page of its record, under which the older ones read stay. */
async function readOpen(): Promise<void> {
  const id = get().openId
  if (!id) return
  try {
    const page = await api.standingAgent(id)
    if (get().openId !== id) return
    set((s) => {
      const last = page.rounds.at(-1)
      const older = last ? (s.view?.rounds ?? []).filter((r) => r.startedAt < last.startedAt) : []
      return {
        view: { ...page, rounds: [...page.rounds, ...older], more: older.length > 0 ? s.view!.more : page.more },
        since: s.since ?? { ...page.agent.since, at: page.agent.openedAt },
      }
    })
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) closeAgent()
    else reportError(err, 'The standing agent could not be read.')
  }
}

export function openAgent(id: string): void {
  // One thing at a time in the panel's place.
  useOrbital.setState((s) => (s.ui.selectedId ? { ui: { ...s.ui, selectedId: null, fileViewer: null } } : s))
  if (get().openId === id) return set({ roundId: null })
  set({ ...CLOSED, openId: id })
  void readOpen().then(() => {
    if (get().openId === id && get().view) return api.standingAction(id, 'opened').catch(() => {})
  })
}

export const closeAgent = (): void => {
  if (get().openId !== null) set(CLOSED)
}

/** Whether something stands at the map's right: a session's panel, or a standing agent's in its place. */
export function usePanelOpen(): boolean {
  const session = useOrbital((s) => s.ui.selectedId !== null)
  return useStanding((s) => s.openId !== null) || session
}

export const openRound = (roundId: string | null): void => set({ roundId })

useOrbital.subscribe((state, before) => {
  if (state.ui.selectedId !== before.ui.selectedId && state.ui.selectedId !== null && get().openId !== null) closeAgent()
})

export async function loadOlderRounds(): Promise<void> {
  const { openId, view } = get()
  const last = view?.rounds.at(-1)
  if (!openId || !last) return
  await act('The older rounds could not be read.', async () => {
    const page = await api.standingAgent(openId, last.startedAt)
    set((s) => (s.view && s.openId === openId ? { view: { ...s.view, rounds: [...s.view.rounds, ...page.rounds], more: page.more } } : s))
  })
}

export const runAgent = (id: string) => act('It could not be started.', () => api.standingAction(id, 'run').catch(saidPlainly('It could not be started.')))
export const pauseAgent = (id: string, paused: boolean) => act('It could not be paused.', () => api.standingAction(id, paused ? 'pause' : 'resume'))
export const resultSeen = (id: string) => act('The result could not be put away.', () => api.standingResultSeen(id))
export const deleteAgent = (id: string) => act('The standing agent could not be deleted.', () => api.deleteStandingAgent(id))
/** What is wrong with it, in a sentence; null once it is saved. */
export const changeAgent = (id: string, draft: StandingDraft) => refusedBy(() => api.changeStandingAgent(id, draft))
export const answerProposal = (id: string, answer: { approved: boolean; draft?: StandingDraft }) => refusedBy(() => api.answerStandingProposal(id, answer))

/** Rethrows a refusal as its own sentence, for the toast. */
function saidPlainly(fallback: string) {
  return (err: unknown): never => { throw new Error(refusalOf(err, fallback)) }
}

async function refusedBy(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run()
    return null
  } catch (err) {
    return refusalOf(err, 'It could not be saved. Try it again.')
  }
}

/** How many times a failed read is tried again, and after how long the first time (doubled each time). */
const READ_TRIES = 4
const READ_WAIT_MS = 2000

/** The list of agents. A failed read is recorded and read again, so the list is not left empty for good. */
export function loadAgents(attempt = 0): void {
  api.standingAgents().then((agents) => set({ agents }), (err: unknown) => {
    recordError(err, 'The standing agents could not be read.')
    if (attempt < READ_TRIES) setTimeout(() => loadAgents(attempt + 1), READ_WAIT_MS * 2 ** attempt)
  })
}

async function readProposal(id: string, attempt = 0): Promise<void> {
  try {
    const proposal = await api.standingProposal(id)
    set((s) => ({ proposals: { ...s.proposals, [id]: proposal } }))
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      set((s) => ({ proposals: { ...s.proposals, [id]: null } }))
      return
    }
    recordError(err, 'The proposal could not be read.')
    if (attempt < READ_TRIES) setTimeout(() => void readProposal(id, attempt + 1), READ_WAIT_MS * 2 ** attempt)
  }
}

/** A proposal a session made, followed while its card is shown. Undefined until it is read. */
export function useProposal(id: string): StandingProposal | null | undefined {
  const connected = useOrbital((s) => s.ui.wsStatus === 'open')
  useEffect(() => {
    if (!connected) return
    void readProposal(id)
    return getSocket().subscribe(STANDING_TOPIC, (msg: StandingEvent) => {
      // A newer one takes an open one's place, which is told of the newer alone.
      if (msg.event === 'proposal' && (msg.proposal.id === id || get().proposals[id]?.state === 'pending')) void readProposal(id)
    })
  }, [id, connected])
  return useStanding((s) => s.proposals[id])
}

/** Keeps the agents as the server has them, for the window that lists them. */
export function useStandingAgents(): void {
  const on = useOrbital((s) => standingEnabled(s.settings))
  const connected = useOrbital((s) => s.ui.wsStatus === 'open')
  useEffect(() => {
    if (on) return () => set({ agents: [], ...CLOSED })
  }, [on])
  useEffect(() => {
    if (!on || !connected) return
    const release = getSocket().subscribe(STANDING_TOPIC, (msg: StandingEvent) => {
      if (msg.event === 'remove') {
        if (get().openId === msg.id) closeAgent()
        set((s) => ({ agents: s.agents.filter((a) => a.id !== msg.id) }))
      }
      if (msg.event !== 'upsert' && msg.event !== 'result') return
      putAgent(msg.agent)
      if (msg.agent.id === get().openId) void readOpen()
    })
    // After the subscription, so nothing falls between the two.
    loadAgents()
    void readOpen()
    return release
  }, [on, connected])
}
