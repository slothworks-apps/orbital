import { create } from 'zustand'
import { GALAXY_MIN_SESSIONS } from '@orbital/shared/galaxies'
import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import { crewEnabled, leadsCrew } from '../lib/crew'
import { canGroup, galaxiesEnabled, groupsOf, type SessionGroup } from '../lib/galaxies'
import { mapTheme, useOrbital } from './store'

/**
 * What the user is doing with groups right now, and the actions every
 * surface shares (spec 2026-12-29-galaxy-design). The groups themselves are
 * not here: each session carries its own (`lib/galaxies.ts`).
 */
interface GalaxyUi {
  /** The group the map or the desk shows the inside of; null for the whole of it. */
  openId: string | null
  /** The lead of the crew shown from the inside, in the group above it or on the map itself (`Feature - Crew` 86e). */
  crewId: string | null
  /** The jump under way, and how to be done with it at once. */
  finishJump: (() => void) | null
  /** Sessions picked with ⇧-click, in the order they were (85d). */
  picked: readonly string[]
  /** *Add sessions…*: the picked ones go to this group, and a plain click picks. */
  addingTo: string | null
  /** *New group…* in a session's menu: a plain click picks what goes with it. */
  picking: boolean
  /** A group just made, whose name is still a field (85d MAKE 3). */
  namingId: string | null
  /** *Rename…* from a row of the sidebar: the field is in the row, wherever the group's body is. */
  rowNamingId: string | null
  /** The planets on their way together, before the group is made (85d MAKE 2). */
  gathering: readonly string[]
  /** End group asks about this one (85j). */
  endingId: string | null
  /** A group's open menu: at the pointer, or under the ⋯ of the bar inside, which leaves out what the bar has. */
  menu: { id: string; at: { x: number; y: number } | Element; fromRow?: boolean } | null
  /** Rows of the sidebar left unfolded. */
  unfolded: readonly string[]
}

export const useGalaxyUi = create<GalaxyUi>(() => ({
  openId: null,
  crewId: null,
  finishJump: null,
  picked: [],
  addingTo: null,
  picking: false,
  namingId: null,
  rowNamingId: null,
  gathering: [],
  endingId: null,
  menu: null,
  unfolded: [],
}))

const set = useGalaxyUi.setState
const get = useGalaxyUi.getState

/** Whether the map draws groups now: the feature is on, and the theme has a drawing for them. */
export const drawsGroups = (settings: Record<string, string>): boolean =>
  galaxiesEnabled(settings) && mapTheme(settings) !== 'archipelago'

/** Whether the map draws a crew as a body of its own, with an inside. */
export const drawsCrews = (settings: Record<string, string>): boolean =>
  crewEnabled(settings) && mapTheme(settings) !== 'archipelago'

/** Groups are not drawn any more: whatever the user was doing with them is over. A crew stays open: it can stand alone. */
export function leaveGroups(): void {
  get().finishJump?.()
  set({ openId: null, picked: [], addingTo: null, picking: false, namingId: null, rowNamingId: null, gathering: [], endingId: null, menu: null })
}

/** The group shown under `id` now, or undefined. */
export function groupNow(id: string): SessionGroup | undefined {
  const { sessions, settings } = useOrbital.getState()
  return groupsOf(sessions, settings).get(id)
}

/** Goes into a group, where the map's theme draws groups at all. */
export function openGroup(id: string): void {
  if (!drawsGroups(useOrbital.getState().settings)) return
  if (groupNow(id)) set({ openId: id, crewId: null, menu: null, picked: [], addingTo: null, picking: false, namingId: null })
}

export function closeGroup(): void {
  set({ openId: null, crewId: null })
}

/** Goes inside a crew and opens its lead: the one session of it the user talks to. */
export function openCrewInside(leadId: string): void {
  const { sessions, settings, select, ui } = useOrbital.getState()
  if (!leadsCrew(sessions[leadId]) || !drawsCrews(settings)) return
  set({ crewId: leadId, menu: null, picked: [], addingTo: null, picking: false, namingId: null })
  if (ui.selectedId !== leadId) void select(leadId)
}

/** *Show on the map*, from a list: straight to the crew, with the way back leading to the group it is in (86e). */
export function showCrew(leadId: string): void {
  const groupId = useOrbital.getState().sessions[leadId]?.galaxy?.id
  if (get().openId !== groupId) set({ openId: groupId && groupNow(groupId) && drawsGroups(useOrbital.getState().settings) ? groupId : null })
  openCrewInside(leadId)
}

/** One level out: to the group the crew is in, or to the map. */
export function closeCrewInside(): void {
  set({ crewId: null })
}

/**
 * Escape's step where groups are involved, before the map's own, which lets
 * go of the open session: a jump is finished, a picking is dropped, and with
 * no session open the inside is left. False when it had nothing to do.
 */
export function escapeGroup(sessionOpen: boolean): boolean {
  const { finishJump, picked, openId, crewId } = get()
  if (finishJump) finishJump()
  else if (picked.length > 0 || clicksPick()) dropPicked()
  else if (crewId !== null && !sessionOpen) closeCrewInside()
  else if (openId !== null && !sessionOpen) closeGroup()
  else return false
  return true
}

/** ⇧-click: picks the session, or lets it go. A session that cannot be grouped is not picked. */
export function togglePicked(sessionId: string): void {
  const { sessions, settings } = useOrbital.getState()
  const session = sessions[sessionId]
  if (!session || !drawsGroups(settings) || !canGroup(session)) return
  set((s) => ({
    picked: s.picked.includes(sessionId) ? s.picked.filter((id) => id !== sessionId) : [...s.picked, sessionId],
  }))
}

/** *New group…*: the session is picked, and the next clicks pick what goes with it. */
export function pickWith(sessionId: string): void {
  set({ picked: [sessionId], openId: null, crewId: null, picking: true, addingTo: null })
}

export function dropPicked(): void {
  set({ picked: [], addingTo: null, picking: false })
}

/** Whether a plain click picks now instead of opening. */
export const clicksPick = (s: Pick<GalaxyUi, 'addingTo' | 'picking'> = get()): boolean => s.addingTo !== null || s.picking

/**
 * What a click on a session does before it opens it: with ⇧, or while
 * sessions are being added to a group, it picks. True when it did.
 */
export function clickPicks(sessionId: string, shift: boolean): boolean {
  if (!drawsGroups(useOrbital.getState().settings)) return false
  if (!shift && !clicksPick()) return false
  togglePicked(sessionId)
  return true
}

/** *Add sessions…*: back to the map, where the next clicks pick what goes in. */
export function pickForGroup(id: string): void {
  set({ openId: null, crewId: null, menu: null, picked: [], addingTo: id, picking: false })
}

/**
 * *Group* on the picking bar: what was picked becomes a group, or goes into
 * the one sessions are being added to. On the planet map the planets drift
 * together first (`gathering`, 85d MAKE 2), and the map makes the group.
 */
export function groupPicked(): void {
  const { picked, addingTo, openId } = get()
  if (addingTo !== null) {
    void addToGroup(addingTo, picked)
    dropPicked()
    return
  }
  if (picked.length < GALAXY_MIN_SESSIONS) return
  if (openId === null && mapTheme(useOrbital.getState().settings) === 'planets') {
    set({ gathering: picked, picked: [], picking: false })
  } else void makeGroup(picked)
}

/** Makes a group and leaves its name open for typing. */
export async function makeGroup(sessionIds: readonly string[]): Promise<void> {
  try {
    const { id } = await api.createGroup([...sessionIds])
    // Inside another group its body is not drawn, and a field nobody sees would wait there.
    set({ namingId: get().openId === null ? id : null, picked: [], picking: false })
  } catch (err) {
    reportError(err, 'Could not make the group')
  }
}

export async function addToGroup(id: string, sessionIds: readonly string[]): Promise<void> {
  if (sessionIds.length === 0) return
  try {
    await api.addToGroup(id, [...sessionIds])
  } catch (err) {
    reportError(err, 'Could not add to the group')
  }
}

export async function takeOutOfGroup(sessionId: string): Promise<void> {
  try {
    await api.takeOutOfGroup(sessionId)
  } catch (err) {
    reportError(err, 'Could not take the session out of its group')
  }
}

export async function renameGroup(id: string, name: string): Promise<void> {
  const next = name.trim()
  if (next === '' || next === groupNow(id)?.name) return
  try {
    await api.renameGroup(id, next)
  } catch (err) {
    reportError(err, 'Could not rename the group')
  }
}

/** Takes the group apart; its sessions go on. No question, and a line that says what stayed. */
export async function ungroup(id: string): Promise<void> {
  const group = groupNow(id)
  if (!group) return
  set({ menu: null })
  try {
    await api.ungroup(id)
    useOrbital.setState({ toast: { kind: 'info', message: `Ungrouped ${group.name} · its sessions go on` } })
  } catch (err) {
    reportError(err, 'Could not ungroup')
  }
}

/** Ends every session of the group that is Orbital's. Rejects on failure, so the question stays up. */
export async function endGroup(id: string): Promise<void> {
  const name = groupNow(id)?.name ?? 'the group'
  const { ended, cutOff } = await api.endGroup(id)
  useOrbital.setState({
    toast: {
      kind: 'info',
      message: `Ended ${ended.length} ${ended.length === 1 ? 'session' : 'sessions'} of ${name}`,
      action: {
        label: 'Undo',
        run: () =>
          void Promise.all(
            ended.map((sid) => api.reopenSession(sid, cutOff.includes(sid) ? { cutOff: true } : {})),
          ).catch((err: unknown) => reportError(err, 'Could not bring every session back')),
      },
    },
  })
}

/** Opens a group's row in the sidebar; nothing when it is open already. */
export function unfoldGroup(id: string): void {
  set((s) => (s.unfolded.includes(id) ? s : { unfolded: [...s.unfolded, id] }))
}

export function toggleFold(id: string): void {
  set((s) => ({ unfolded: s.unfolded.includes(id) ? s.unfolded.filter((x) => x !== id) : [...s.unfolded, id] }))
}
