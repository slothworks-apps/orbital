/**
 * The Mac's dictation routes (spec 2026-12-29-voice-dictation-design →
 * Server API; `server/src/dictation/routes.ts`), as thin fetchers over the
 * app's own transport.
 */
import type { DictationStatus } from '@orbital/shared/dictation'
import { ApiError, apiFetch } from '../api'

/**
 * Why the Mac did not transcribe: not ready here (off, no model, not a Mac),
 * or it tried and failed. `keep: false` on a failure that sending the same
 * recording again cannot mend; otherwise it is kept for Try again.
 */
export type TranscribeAnswer = { kind: 'text'; text: string } | { kind: 'not_ready' } | { kind: 'failed'; keep?: false }

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, init)
  if (!response.ok) throw new ApiError((await response.text()) || response.statusText, response.status, url)
  return (await response.json()) as T
}

/** `path` for `machine`: the phone routes a request to one member of the group by `?machine=`; null, the default member. */
function routed(path: string, machine: string | null = null): string {
  return machine === null ? path : `${path}?machine=${encodeURIComponent(machine)}`
}

export const dictationApi = {
  status: (machine: string | null = null) => json<DictationStatus>(routed('/api/dictation', machine)),
  startDownload: () => json<DictationStatus>('/api/dictation/download', { method: 'POST' }),
  cancelDownload: () => json<DictationStatus>('/api/dictation/download', { method: 'DELETE' }),
  deleteModel: () => json<DictationStatus>('/api/dictation/model', { method: 'DELETE' }),

  /** The mic was pressed: the model loads while the user speaks. A refusal changes nothing here. */
  async warm(machine: string | null = null): Promise<void> {
    try {
      await apiFetch(routed('/api/dictation/warm', machine), { method: 'POST' })
    } catch {
      // The transcription that follows says what is wrong, if anything is.
    }
  },

  /** `command`: said to Houston, so the transcriber is given the names it may hold. */
  async transcribe(wav: Blob, { command = false }: { command?: boolean } = {}): Promise<TranscribeAnswer> {
    const body = new FormData()
    body.append('file', wav, 'dictation.wav')
    let response: Response
    try {
      response = await apiFetch(command ? '/api/dictation/transcribe?for=command' : '/api/dictation/transcribe', { method: 'POST', body })
    } catch {
      return { kind: 'failed' }
    }
    if (response.ok) {
      const { text } = (await response.json()) as { text?: unknown }
      return { kind: 'text', text: typeof text === 'string' ? text : '' }
    }
    // 409 is every refusal before transcribing (`off`, `not_ready`, `unavailable`):
    // dictation cannot run on this Mac as it stands. Anything else is a failure.
    return response.status === 409 ? { kind: 'not_ready' } : { kind: 'failed' }
  },
}
