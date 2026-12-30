import { useEffect } from 'react'
import { create } from 'zustand'
import type { CrewRole } from '@orbital/shared/crew'
import { api, type CrewProposalAnswer } from '../lib/api'
import { canLeadCrew, crewEnabled, rememberMembers, workingLine, type Crew, type CrewAnswer } from '../lib/crew'
import { reportError } from '../lib/errors'
import type { ApiSession, ChatMessage } from '../lib/types'
import { useOrbital } from './store'

/** Whom a Stop left working, and what is asked about them (86h). */
export interface StopAsk {
  leadId: string
  /** The member that was stopped; null for the lead. */
  memberId: string | null
  /** Those under it that work. */
  labels: string[]
}

/**
 * The crews read so far, by their lead, and what the user is doing with them
 * (spec 2026-12-29-crew-design). A crew is read as a whole and read again
 * when its lead's `rev` moves; its members are not in the main store.
 */
interface CrewState {
  views: Record<string, Crew>
  /** What each open member has said, by its id. */
  messages: Record<string, ChatMessage[]>
  /** What was answered for members in this window, by lead: a line each in the lead's transcript. */
  answers: Record<string, CrewAnswer[]>
  /** The request opened out of turn, by lead (86c). */
  openRequest: Record<string, string>
  stopAsk: StopAsk | null
  /** *Make it a crew…* is open for this session. */
  makingId: string | null
}

export const useCrewStore = create<CrewState>(() => ({
  views: {}, messages: {}, answers: {}, openRequest: {}, stopAsk: null, makingId: null,
}))

const set = useCrewStore.setState
const get = useCrewStore.getState

const reading = new Map<string, { again: boolean }>()

/** Reads the crew. One read at a time per lead: what changes meanwhile is read once more after it. */
export async function readCrew(leadId: string): Promise<void> {
  const under = reading.get(leadId)
  if (under) {
    under.again = true
    return
  }
  const mine = { again: false }
  reading.set(leadId, mine)
  try {
    do {
      mine.again = false
      seat(await api.crew(leadId))
    } while (mine.again)
  } catch {
    // Off, gone, or a device out of reach: what was read stays, and the next change asks again.
  } finally {
    reading.delete(leadId)
  }
}

/** Keeps the crew, and puts its members' requests where the decision cards look for one. */
export function seat(crew: Crew): void {
  rememberMembers(crew)
  set((s) => ({ views: { ...s.views, [crew.leadId]: crew } }))
  useOrbital.setState((state) => {
    const pendingDecisions = { ...state.pendingDecisions }
    let changed = false
    for (const { session } of crew.members) {
      const now = session.pendingDecision ?? undefined
      if (pendingDecisions[session.id]?.id === now?.id) continue
      changed = true
      if (now) pendingDecisions[session.id] = now
      else delete pendingDecisions[session.id]
    }
    return changed ? { pendingDecisions } : {}
  })
}

/**
 * The crew the session leads, read when it is first shown and whenever it
 * changes. Undefined until then, and for a session that cannot lead one.
 */
export function useCrew(session: Pick<ApiSession, 'id' | 'capabilities' | 'crewLeadId' | 'crew'> | undefined): Crew | undefined {
  const on = useOrbital((s) => crewEnabled(s.settings))
  const connected = useOrbital((s) => s.ui.wsStatus === 'open')
  const id = session && canLeadCrew(session) ? session.id : undefined
  const rev = session?.crew?.rev
  useEffect(() => {
    if (on && id && connected) void readCrew(id)
  }, [on, id, rev, connected])
  return useCrewStore((s) => (on && id ? s.views[id] : undefined))
}

/** How often an open member's conversation is read again while it works: nothing of a member comes over the socket. */
const MEMBER_READ_MS = 2000

/** What a member has said, read again while it works and when its crew changes. Undefined before the first read. */
export function useMemberMessages(leadId: string, memberId: string, working: boolean): ChatMessage[] | undefined {
  const rev = useOrbital((s) => s.sessions[leadId]?.crew?.rev)
  useEffect(() => {
    let over = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const messages = await api.crewMemberMessages(leadId, memberId)
        if (over) return
        // An unchanged answer must not redraw the transcript under the reader.
        const held = get().messages[memberId]
        const last = messages.at(-1)
        if (!held || held.length !== messages.length || JSON.stringify(held.at(-1)) !== JSON.stringify(last)) {
          set((s) => ({ messages: { ...s.messages, [memberId]: messages } }))
        }
      } catch {
        // The next read asks again.
      }
      if (!over && working) timer = setTimeout(() => void read(), MEMBER_READ_MS)
    }
    void read()
    return () => {
      over = true
      clearTimeout(timer)
    }
  }, [leadId, memberId, working, rev])
  return useCrewStore((s) => s.messages[memberId])
}

/** Runs what was asked of a crew, reports a refusal, and reads the crew again either way. */
async function act(leadId: string, failed: string, run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    return true
  } catch (err) {
    reportError(err, failed)
    return false
  } finally {
    void readCrew(leadId)
  }
}

export const answerProposal = (leadId: string, proposalId: number, answer: CrewProposalAnswer): Promise<boolean> =>
  act(leadId, 'Could not answer the proposal', () => api.answerCrewProposal(leadId, proposalId, answer))

export const pauseCrew = (leadId: string, paused: boolean): Promise<boolean> =>
  act(leadId, paused ? 'Could not pause the crew' : 'Could not let the crew go on', () => api.pauseCrew(leadId, paused))

export const continueMember = (leadId: string, memberId: string): Promise<boolean> =>
  act(leadId, 'Could not let the member go on', () => api.continueCrewMember(leadId, memberId))

/** Stops a member at once, and asks about those working under it (86h). */
export async function stopMember(leadId: string, memberId: string): Promise<void> {
  await act(leadId, 'Could not stop the member', async () => {
    const labels = await api.stopCrewMember(leadId, memberId)
    set({ stopAsk: labels.length > 0 ? { leadId, memberId, labels } : null })
  })
}

/** After the lead's own Stop: asks about its members, when any works. */
export function askAboutMembers(leadId: string): void {
  const crew = get().views[leadId]
  const labels = crew?.members.filter((m) => m.state === 'working').map((m) => m.label) ?? []
  if (labels.length > 0) set({ stopAsk: { leadId, memberId: null, labels } })
}

export async function stopThemToo(ask: StopAsk): Promise<void> {
  set({ stopAsk: null })
  await act(ask.leadId, `Could not stop everyone. ${workingLine(ask.labels)}`, () =>
    ask.memberId === null
      ? api.stopCrewMembers(ask.leadId)
      : api.stopCrewMember(ask.leadId, ask.memberId, { members: true }))
}

export const letThemFinish = (): void => set({ stopAsk: null })

/** Takes a request ahead of its turn. */
export const openRequest = (leadId: string, decisionId: string): void =>
  set((s) => ({ openRequest: { ...s.openRequest, [leadId]: decisionId } }))

/** Keeps what was answered for a member as a line in the lead's transcript; null takes it back. */
export function noteAnswer(leadId: string, decisionId: string, answer: CrewAnswer | null): void {
  set((s) => {
    const others = (s.answers[leadId] ?? []).filter((a) => a.id !== decisionId)
    return { answers: { ...s.answers, [leadId]: answer ? [...others, answer] : others } }
  })
}

/** A role with nothing decided about it yet. */
export const newRole = (name: string): CrewRole => ({
  id: crypto.randomUUID(), name, instructions: '', model: null, access: 'write', mode: null, place: 'shared', territory: [], startsMembers: true,
})
