/**
 * One step of a command, done through the routes the app's own buttons use,
 * so what is checked and allowed is the same as for a click (spec
 * 2026-12-30-command-orbital-in-words-design § How it works).
 */
import { DEFAULT_PROVIDER } from '@orbital/shared/providers'
import type { HoustonStep, HoustonTarget } from '@orbital/shared/houston'
import { api, ApiError } from '../lib/api'
import { isMemberOffline } from '../lib/devices'
import { progressListEnabled } from '../lib/experimental'
import { endRefused, REFUSALS } from '../lib/worktree'
import { useOrbital } from '../store/store'

/** What a step made, for the steps after it and for the line that says it is done. */
export type StepResult = {
  /** The session it started. */
  sessionId?: string
  /** The tag it created. */
  tagId?: number
  /** Puts back what was there before; absent where nothing can. */
  undo?: () => Promise<void>
}

/** What the earlier steps of the same command made, by step id. */
export type Made = ReadonlyMap<string, StepResult>

/** Why a step could not even be asked for, in the words shown for it. */
export class StepRefused extends Error {}

export const ASKS_YOU = 'It is asking you something, so the message would be its answer. Open it to answer.'

export function targetId(target: HoustonTarget, made: Made): string {
  if (!('startedBy' in target)) return target.id
  const id = made.get(target.startedBy)?.sessionId
  if (id === undefined) throw new StepRefused('The session it is for was not started.')
  return id
}

/** Whether the session waits for an answer, which a message would be taken as. */
export function asksSomething(
  id: string, state: Pick<ReturnType<typeof useOrbital.getState>, 'pendingDecisions' | 'sessions'> = useOrbital.getState(),
): boolean {
  return state.pendingDecisions[id] != null || state.sessions[id]?.pendingDecision != null
}

const RESULT: StepResult = {}

/** `launchId`: the id a session starts under. The same one again never starts a second session. */
export async function runStep(step: HoustonStep, made: Made, launchId: string): Promise<StepResult> {
  const store = useOrbital.getState()
  const sessionOf = (id: string) => useOrbital.getState().sessions[id]
  const tagOf = (own: number | null) => (step.tagFrom === undefined ? own : (made.get(step.tagFrom)?.tagId ?? null))
  switch (step.op) {
    case 'start_session': {
      const tagId = tagOf(step.tagId)
      const progressList = step.harness === null && (await progressListHere(step))
      const id = await store.launchSession({
        cwd: step.cwd,
        prompt: step.prompt,
        permissionMode: step.permissionMode ?? '',
        requireDirectory: true,
        sessionId: launchId,
        ...(step.machine ? { machine: step.machine.id } : {}),
        ...(step.provider ? { provider: step.provider } : {}),
        ...(step.model ? { model: step.model } : {}),
        ...(step.effort ? { effort: step.effort } : {}),
        ...(tagId !== null ? { tagId } : {}),
        ...(step.harness ? { harness: { templateId: step.harness.templateId, inputs: step.harness.inputs, lucky: false } } : {}),
        ...(progressList ? { progressList: true } : {}),
      })
      return { sessionId: id, undo: async () => void (await api.endSession(id)) }
    }
    case 'send_message': {
      const id = targetId(step.session, made)
      if (asksSomething(id)) throw new StepRefused(ASKS_YOU)
      await store.sendMessageText(id, step.text)
      return RESULT
    }
    case 'rename_session': {
      const id = targetId(step.session, made)
      const before = sessionOf(id)?.title
      await api.renameSession(id, step.title)
      return before ? { undo: async () => void (await api.renameSession(id, before)) } : RESULT
    }
    case 'pin_session': {
      const id = targetId(step.session, made)
      const before = sessionOf(id)?.pinnedAt != null
      await api.setSessionPinned(id, step.pinned)
      return before === step.pinned ? RESULT : { undo: async () => void (await api.setSessionPinned(id, before)) }
    }
    case 'set_model': {
      const id = targetId(step.session, made)
      const before = sessionOf(id)
      await api.setSessionModel(id, step.model)
      const model = before?.model
      return model ? { undo: async () => void (await api.setSessionModel(id, model, before.effort ?? undefined)) } : RESULT
    }
    case 'tag_session': {
      const id = targetId(step.session, made)
      const before = sessionOf(id)?.tagIds
      const tagId = tagOf(step.tagId)
      await api.setSessionTags(id, tagId === null ? [] : [tagId])
      return before ? { undo: async () => void (await api.setSessionTags(id, before)) } : RESULT
    }
    case 'attach_harness': {
      const id = targetId(step.session, made)
      await api.attachHarness(id, step.harness.templateId, step.harness.inputs)
      return { undo: () => api.removeHarness(id) }
    }
    case 'interrupt_session':
      await api.interrupt(targetId(step.session, made))
      return RESULT
    case 'end_session': {
      const id = targetId(step.session, made)
      const answer = await store.endSession(id)
      if (endRefused(answer)) throw new StepRefused(REFUSALS[answer.error])
      return { undo: async () => void (await api.reopenSession(id)) }
    }
    case 'create_tag': {
      const tagId = await store.createTag(step.name)
      return { tagId, undo: () => removeTag(tagId) }
    }
    case 'delete_tag':
      await removeTag(step.tagId)
      return RESULT
    case 'open_session':
    case 'open_view':
      // The window's own, done by the store once everything else is.
      return RESULT
  }
}

async function removeTag(id: number): Promise<void> {
  await api.deleteTag(id)
  await useOrbital.getState().refreshTags()
}

/** New session's progress list switch remembers the folder; a session started from here gets what it would. */
async function progressListHere(step: Extract<HoustonStep, { op: 'start_session' }>): Promise<boolean> {
  if ((step.provider ?? DEFAULT_PROVIDER) !== DEFAULT_PROVIDER) return false
  if (!progressListEnabled(useOrbital.getState().settings)) return false
  try {
    return (await api.listProjects(step.machine?.id)).find((row) => row.cwd === step.cwd)?.lastProgressList === true
  } catch {
    return false
  }
}

/** The routes' codes a step can meet, in words. */
const CODES: Record<string, string> = {
  no_such_directory: 'That folder is not there.',
  directory_missing: 'That folder is not there.',
  unknown_tag: 'That tag is not there any more.',
  harness_disabled: 'Harness is switched off in Settings.',
  in_setup: 'The session has not started yet.',
  forbidden: 'This phone is not allowed to do that.',
  not_found: 'It is not there any more.',
  'not found': 'It is not there any more.',
}

/** Why a step failed, as one plain sentence. `machine`: where it was to happen, when that is another device. */
export function whyFailed(err: unknown, machine: string | null, host: string): string {
  if (err instanceof StepRefused) return err.message
  if (isMemberOffline(err)) return `${machine ?? 'The device'} can’t be reached.`
  // `fetch` and the phone's tunnel both say "not delivered" this way.
  if (err instanceof TypeError) return `${machine ?? host} can’t be reached.`
  if (err instanceof ApiError) {
    const body = bodyOf(err.message)
    const code = typeof body?.error === 'string' ? body.error : null
    if (typeof body?.message === 'string' && body.message) return sentence(body.message)
    if (code !== null && CODES[code]) return CODES[code]
    // A route's own words, not a code.
    if (code !== null && code.includes(' ')) return sentence(code)
    return `Orbital refused it (${code ?? err.status}).`
  }
  return err instanceof Error && err.message ? sentence(err.message) : 'It did not work.'
}

function bodyOf(text: string): { error?: unknown; message?: unknown } | null {
  try {
    const body: unknown = JSON.parse(text)
    return typeof body === 'object' ? body : null
  } catch {
    return null
  }
}

function sentence(text: string): string {
  const trimmed = text.trim()
  const upper = trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
  return /[.!?…]$/.test(upper) ? upper : `${upper}.`
}
