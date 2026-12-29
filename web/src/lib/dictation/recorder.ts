/**
 * Recording in the window, on the Mac and in the phone's WebView alike: the
 * microphone through an AudioWorklet into memory, a smoothed level for the
 * composer to draw, and on stop a WAV at `WAV_RATE` for the Mac's
 * transcriber (spec 2026-12-29-voice-dictation-design).
 */
import { MAX_RECORDING_MS } from '@orbital/shared/dictation'
import { createSpeechTracker, levelFromRms, rmsDb } from './level'
import { WAV_RATE, encodeWav } from './wav'

export type RecordingEnd = 'pause' | 'max'

export type Recording = {
  /** 0..1, smoothed; 0 at or below the gate. */
  level(): number
  /** Ends the recording and releases the microphone: the WAV, or null when no speech was heard. */
  stop(): Promise<Blob | null>
  /** Record again: drops what was recorded and starts over on the same microphone. */
  restart(): void
  /** Ends the recording, releases the microphone and keeps nothing. */
  cancel(): void
  /** How much has been recorded since the start or the last restart. */
  elapsedMs(): number
}

export type RecordingOptions = {
  /** Ends the recording after this much silence following speech; null never does. */
  endOnPauseMs: number | null
  /** Called once a recording should end — after the pause or at `MAX_RECORDING_MS`; the caller then stops it. */
  onEnd: (reason: RecordingEnd) => void
}

/** Frames the worklet collects before posting them, so the main thread is not woken every render quantum. */
const WORKLET_BATCH_FRAMES = 512

/** The worklet: copies its input's first channel out in batches of `WORKLET_BATCH_FRAMES`. */
const WORKLET_SOURCE = `
class OrbitalDictationCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.batch = new Float32Array(${WORKLET_BATCH_FRAMES})
    this.filled = 0
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) {
      let read = 0
      while (read < channel.length) {
        const n = Math.min(channel.length - read, this.batch.length - this.filled)
        this.batch.set(channel.subarray(read, read + n), this.filled)
        this.filled += n
        read += n
        if (this.filled === this.batch.length) {
          this.port.postMessage(this.batch, [this.batch.buffer])
          this.batch = new Float32Array(${WORKLET_BATCH_FRAMES})
          this.filled = 0
        }
      }
    }
    return true
  }
}
registerProcessor('orbital-dictation-capture', OrbitalDictationCapture)
`
const WORKLET_NAME = 'orbital-dictation-capture'

/**
 * An AudioContext at `WAV_RATE` fed by `stream`, where the browser can
 * resample the microphone itself; otherwise one at the device's rate, and
 * the recording is resampled on stop.
 */
function openContext(stream: MediaStream): { ctx: AudioContext; source: MediaStreamAudioSourceNode } {
  try {
    const ctx = new AudioContext({ sampleRate: WAV_RATE })
    try {
      return { ctx, source: ctx.createMediaStreamSource(stream) }
    } catch {
      void ctx.close()
    }
  } catch {
    // No AudioContext at a chosen rate here.
  }
  const ctx = new AudioContext()
  return { ctx, source: ctx.createMediaStreamSource(stream) }
}

async function loadWorklet(ctx: AudioContext): Promise<void> {
  const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }))
  try {
    await ctx.audioWorklet.addModule(url)
  } finally {
    URL.revokeObjectURL(url)
  }
}

function concat(chunks: Float32Array[], length: number): Float32Array {
  const all = new Float32Array(length)
  let offset = 0
  for (const chunk of chunks) {
    all.set(chunk, offset)
    offset += chunk.length
  }
  return all
}

async function resample(samples: Float32Array, rate: number): Promise<Float32Array> {
  if (rate === WAV_RATE || samples.length === 0) return samples
  const offline = new OfflineAudioContext(1, Math.ceil((samples.length * WAV_RATE) / rate), WAV_RATE)
  const buffer = offline.createBuffer(1, samples.length, rate)
  buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0)
  const src = offline.createBufferSource()
  src.buffer = buffer
  src.connect(offline.destination)
  src.start()
  return (await offline.startRendering()).getChannelData(0)
}

/**
 * Opens the microphone and starts recording. Rejects when the microphone is
 * refused or missing; the microphone is released again on any failure.
 */
export async function startRecording(options: RecordingOptions): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
  let ctx: AudioContext | undefined
  let source: MediaStreamAudioSourceNode
  let node: AudioWorkletNode
  try {
    ;({ ctx, source } = openContext(stream))
    await loadWorklet(ctx)
    node = new AudioWorkletNode(ctx, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop())
    void ctx?.close()
    throw error
  }
  const rate = ctx.sampleRate
  const maxFrames = Math.round((MAX_RECORDING_MS * rate) / 1000)
  const speech = createSpeechTracker(options.endOnPauseMs)

  let chunks: Float32Array[] = []
  let frames = 0
  let level = 0
  let ended = false
  let closed = false

  const end = (reason: RecordingEnd) => {
    if (ended) return
    ended = true
    options.onEnd(reason)
  }

  node.port.onmessage = (event: MessageEvent<Float32Array>) => {
    if (closed) return
    const chunk = event.data
    // Past the limit nothing more is kept, whether or not the caller has stopped yet.
    const room = maxFrames - frames
    if (room <= 0) return
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk
    chunks.push(kept)
    frames += kept.length
    const db = rmsDb(kept)
    const dtMs = (kept.length * 1000) / rate
    level = levelFromRms(db, level, dtMs)
    if (speech.push(db, dtMs)) end('pause')
    if (frames >= maxFrames) end('max')
  }
  source.connect(node)
  // A worklet node is only pulled while it leads to the destination; it writes silence there.
  node.connect(ctx.destination)

  const close = () => {
    if (closed) return
    closed = true
    node.port.onmessage = null
    source.disconnect()
    node.disconnect()
    stream.getTracks().forEach((track) => track.stop())
    void ctx.close()
  }

  return {
    level: () => (closed ? 0 : level),
    elapsedMs: () => (frames * 1000) / rate,
    restart() {
      if (closed) return
      chunks = []
      frames = 0
      level = 0
      ended = false
      speech.reset()
    },
    cancel() {
      close()
      chunks = []
    },
    async stop() {
      // A second stop, or one after cancel, has nothing left to give.
      if (closed) return null
      close()
      const recorded = chunks
      chunks = []
      if (!speech.heard()) return null
      return encodeWav(await resample(concat(recorded, frames), rate), WAV_RATE)
    },
  }
}
