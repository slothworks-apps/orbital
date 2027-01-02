import { useCallback, useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import type { CrewRole, CrewSetup } from '@orbital/shared/crew'
import { api, ApiError, type CrewProposalAnswer } from '../lib/api'
import {
  crewEnabled, forgetMembers, keepUnchanged, readsCrew, rememberMembers, workingLine, type Crew, type CrewAnswer,
} from '../lib/crew'
import { reportError } from '../lib/errors'
import { getSocket } from '../lib/socket'
import { forgetStreams, replacedRow, withDelta, withStreamsClosed, type StreamEnds } from '../lib/transcriptRows'
import type { ApiSession, ChatMessage } from '../lib/types'
import { rereadTranscript, useOrbital, type SessionEvent } from './store'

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
  /** What the open member has said, by its id; `read`: its file is in it, not only what came since. */
  messages: Record<string, { rows: ChatMessage[]; read: boolean }>
  /** What was answered for members in this window, by lead: a line each in the lead's transcript. */
  answers: Record<string, CrewAnswer[]>
  /** The request opened out of turn, by lead (86c). */
  openRequest: Record<string, string>
  stopAsk: StopAsk | null
  /** *Make it a crew…* is open for this session. */
  makingId: string | null
  /** *Edit crew…* is open for this lead. */
  editingId: string | null
}

export const useCrewStore = create<CrewState>(() => ({
  views: {}, messages: {}, answers: {}, openRequest: {}, stopAsk: null, makingId: null, editingId: null,
}))

const set = useCrewStore.setState
const get = useCrewStore.getState

const reading = new Map<string, { again: boolean }>()
/** The `rev` each crew was last read for, null for a session without one: several views follow the same crew. */
const readFor = new Map<string, number | null>()

/**
 * Reads the crew. One read at a time per lead: what changes meanwhile is read
 * once more after it. With a `rev`, only when it was not read for it yet.
 */
export async function readCrew(leadId: string, rev?: number | null): Promise<void> {
  if (rev !== undefined) {
    if (readFor.get(leadId) === rev) return
    readFor.set(leadId, rev)
  }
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
    readFor.delete(leadId)
  } finally {
    reading.delete(leadId)
  }
}

/** Keeps the crew, and puts its members' requests where the decision cards look for one. */
export function seat(read: Crew): void {
  const held = get().views[read.leadId]
  const crew = keepUnchanged(held, read)
  rememberMembers(crew)
  if (crew !== held) set((s) => ({ views: { ...s.views, [crew.leadId]: crew } }))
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
    return changed ? { pendingDecisions } : state
  })
}

const without = <T,>(record: Record<string, T>, id: string): Record<string, T> => {
  const { [id]: _dropped, ...rest } = record
  return rest
}

/** Lets go of a crew nobody looks at any more, its members' requests with it. */
function forgetCrew(crew: Crew): void {
  const { leadId, members } = crew
  readFor.delete(leadId)
  forgetMembers(crew)
  set((s) => ({ views: without(s.views, leadId), answers: without(s.answers, leadId), openRequest: without(s.openRequest, leadId) }))
  useOrbital.setState((state) => {
    // With Crew off a member is a session of its own, and so is its request.
    const lost = members.filter((m) => m.session.id in state.pendingDecisions && !(m.session.id in state.sessions))
    if (lost.length === 0) return state
    return { pendingDecisions: lost.reduce((rest, m) => without(rest, m.session.id), state.pendingDecisions) }
  })
}

/** How many views follow each crew. */
const followers = new Map<string, number>()

/** A crew goes with its lead, unless it is still being read, and at once when its device names none any more: Crew was switched off there. */
function forgetOver(): void {
  const { sessions } = useOrbital.getState()
  for (const crew of Object.values(get().views)) {
    const lead = sessions[crew.leadId]
    const over = !lead || lead.status === 'ended'
    if (over ? !followers.has(crew.leadId) : crew.crew !== null && !lead.crew) forgetCrew(crew)
  }
}
useOrbital.subscribe((state, before) => {
  if (state.sessions !== before.sessions) forgetOver()
})

/**
 * The crew of `leadId`, read when it is first shown, whenever `rev` moves and
 * when its device is back (`up`). Undefined until then, and without an id.
 */
export function useCrewOf(leadId: string | undefined, rev: number | undefined, up: boolean): Crew | undefined {
  useEffect(() => {
    if (!leadId) return
    followers.set(leadId, (followers.get(leadId) ?? 0) + 1)
    return () => {
      const left = (followers.get(leadId) ?? 1) - 1
      if (left > 0) return void followers.set(leadId, left)
      followers.delete(leadId)
      forgetOver()
    }
  }, [leadId])
  useEffect(() => {
    if (!leadId) return
    if (up) void readCrew(leadId, rev ?? null)
    // What happened while it was out of reach was told to nobody.
    else readFor.delete(leadId)
  }, [leadId, rev, up])
  return useCrewStore((s) => (leadId ? s.views[leadId] : undefined))
}

/** The crew the session leads. Undefined while it is not read, and for a session with none to read. */
export function useCrew(session: Pick<ApiSession, 'id' | 'capabilities' | 'crewLeadId' | 'crew'> | undefined): Crew | undefined {
  const on = useOrbital((s) => crewEnabled(s.settings))
  const connected = useOrbital((s) => s.ui.wsStatus === 'open')
  return useCrewOf(on && session && readsCrew(session) ? session.id : undefined, session?.crew?.rev, connected)
}

const streamEnds: StreamEnds = {}

const heldRows = (memberId: string): ChatMessage[] => get().messages[memberId]?.rows ?? []

function putRows(memberId: string, rows: ChatMessage[], read = get().messages[memberId]?.read ?? false): void {
  const held = get().messages[memberId]
  if (held?.rows === rows && held.read === read) return
  set((s) => ({ messages: { ...s.messages, [memberId]: { rows, read } } }))
}

/** One page of a session that is in no list: a member's through its lead, a standing agent's round (`leadId` null) by its own id. */
const pageOf = async (leadId: string | null, id: string, before?: string): Promise<ChatMessage[]> =>
  leadId === null ? (await api.getMessagesPage(id, { before })).messages : api.crewMemberMessages(leadId, id, before)

/**
 * Follows what a member says, on its session's own topic as an open session
 * is followed. `read` takes the newest page of its file: once at the start,
 * and wherever the topic may have left something out.
 */
export function followMember(leadId: string | null, memberId: string): { read: () => Promise<void>; close: () => void } {
  let over = false
  /** Its file had something at the last read: what a member is given first is told on no topic. */
  let found = false
  /** Only the newest read is taken; `underWay` is null while none is. */
  let asked = 0
  let underWay: number | null = null
  /** What was said while the page was on its way, and may not be in it. */
  const late = new Set<string>()
  const read = async () => {
    const mine = ++asked
    underWay = mine
    try {
      const page = await pageOf(leadId, memberId)
      if (over || underWay !== mine) return
      const held = heldRows(memberId)
      const again = get().messages[memberId]?.read === true
      const rows = again ? rereadTranscript(held, page) : page
      if (again) forgetStreams(held, streamEnds)
      const ids = new Set(rows.map((m) => m.id))
      found = page.length > 0
      putRows(memberId, [...rows, ...held.filter((m) => !ids.has(m.id) && (!again || late.has(m.id)))], true)
    } catch (err) {
      // A round's conversation is gone for good once history was cleaned.
      if (!over && leadId === null && err instanceof ApiError && err.status === 404 && heldRows(memberId).length === 0) putRows(memberId, [], true)
      // The next message, or the next connection, asks again.
      if (underWay === mine) found = false
    } finally {
      if (underWay === mine) {
        underWay = null
        late.clear()
      }
    }
  }
  const release = getSocket().subscribe(`session:${memberId}`, (msg: SessionEvent | { event: 'dropped' }) => {
    if (over) return
    const rows = heldRows(memberId)
    switch (msg.event) {
      case 'message': {
        const { message } = msg
        putRows(memberId, replacedRow(rows, message, streamEnds) ?? [...rows, message])
        if (underWay !== null) late.add(message.id)
        else if (!found) void read()
        return
      }
      case 'delta':
        return putRows(memberId, withDelta(rows, msg, streamEnds))
      case 'turn_result':
        return putRows(memberId, withStreamsClosed(rows, streamEnds))
      // The branch changed under what is held, or a frame did not fit the phone's relay.
      case 'transcript_reset':
      case 'dropped':
        return void read()
    }
  })
  return {
    read,
    close: () => {
      over = true
      release()
      forgetStreams(heldRows(memberId), streamEnds)
      set((s) => ({ messages: without(s.messages, memberId) }))
    },
  }
}

/** The page before what is held, put above it: how many messages it added, null when it did not come. */
export async function loadOlderOfMember(leadId: string | null, memberId: string): Promise<number | null> {
  const first = heldRows(memberId)[0]?.id
  if (!first) return 0
  try {
    const page = await pageOf(leadId, memberId, first)
    // Closed, or read anew, while it was on its way.
    if (!(memberId in get().messages)) return null
    const rows = heldRows(memberId)
    const ids = new Set(rows.map((m) => m.id))
    const older = page.filter((m) => !ids.has(m.id))
    if (older.length > 0) putRows(memberId, [...older, ...rows])
    return older.length
  } catch {
    return null
  }
}

export interface MemberTranscript {
  /** Undefined before the first read. */
  messages: ChatMessage[] | undefined
  loadOlder: () => Promise<number | null>
  /** There is nothing older. */
  exhausted: boolean
}

/** What an open member has said, followed while it is shown. `up`: its device answers. */
export function useMemberMessages(leadId: string | null, memberId: string, up: boolean): MemberTranscript {
  const followed = useRef<ReturnType<typeof followMember> | null>(null)
  useEffect(() => {
    const mine = followMember(leadId, memberId)
    followed.current = mine
    return mine.close
  }, [leadId, memberId])
  useEffect(() => {
    if (up) void followed.current?.read()
  }, [leadId, memberId, up])

  const [exhausted, setExhausted] = useState(false)
  const loadOlder = useCallback(async () => {
    const added = await loadOlderOfMember(leadId, memberId)
    if (added === 0) setExhausted(true)
    return added
  }, [leadId, memberId])
  const messages = useCrewStore((s) => (s.messages[memberId]?.read ? s.messages[memberId].rows : undefined))
  return { messages, loadOlder, exhausted }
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

export const changeCrew = (leadId: string, setup: CrewSetup): Promise<boolean> =>
  act(leadId, 'Could not change the crew', () => api.changeCrew(leadId, setup))

export const removeMember = (leadId: string, memberId: string): Promise<boolean> =>
  act(leadId, 'Could not remove the member', () => api.removeCrewMember(leadId, memberId))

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

/** Keeps the request the user has begun on open, whatever asks meanwhile. */
export function holdRequest(leadId: string, decisionId: string): void {
  if (get().openRequest[leadId] !== decisionId) openRequest(leadId, decisionId)
}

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
