/**
 * Recording in the window, on the Mac and in the phone's WebView alike: the
 * microphone through an AudioWorklet into memory, a smoothed level for the
 * composer to draw, and on stop a WAV at `WAV_RATE` for the Mac's
 * transcriber (spec 2026-12-29-voice-dictation-design).
 */
import { MAX_RECORDING_MS } from '@orbital/shared/dictation'
import { createSpeechTracker, levelFromRms, rmsDb } from './level'
import { WAV_RATE, encodeWav } from './wav'

/**
 * Why a recording should end: a pause after speech, `MAX_RECORDING_MS`, or
 * the microphone or the audio taken away (a phone call, the device
 * unplugged) — the last is treated like leaving the app.
 */
export type RecordingEnd = 'pause' | 'max' | 'interrupted'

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
  /** Called once a recording should end; the caller then stops or cancels it. */
  onEnd: (reason: RecordingEnd) => void
}

/** Frames the worklet collects before posting them, so the main thread is not woken every render quantum. */
const WORKLET_BATCH_FRAMES = 512
/** How long stop waits for the worklet's last partial batch before it gives up on it. */
const FLUSH_TIMEOUT_MS = 250

/** What the worklet posts: frames of one take; `flushed` marks the answer to a flush. */
type WorkletBatch = { take: number; samples: Float32Array; flushed: boolean }
/** What the worklet is told: a new take starts (drop the partial batch), or post the partial batch now. */
type WorkletCommand = { type: 'take' | 'flush'; take: number }

/**
 * The worklet: copies its input's first channel out in batches of
 * `WORKLET_BATCH_FRAMES`, each tagged with its take, so frames of a take
 * that was restarted can be told apart and dropped.
 */
const WORKLET_SOURCE = `
class OrbitalDictationCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.take = 0
    this.batch = new Float32Array(${WORKLET_BATCH_FRAMES})
    this.filled = 0
    this.port.onmessage = (event) => {
      const { type, take } = event.data
      if (type === 'take') {
        this.take = take
        this.filled = 0
      } else if (type === 'flush' && take === this.take) {
        this.post(true)
      }
    }
  }
  post(flushed) {
    const samples = this.batch.slice(0, this.filled)
    this.port.postMessage({ take: this.take, samples, flushed }, [samples.buffer])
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
        if (this.filled === this.batch.length) this.post(false)
      }
    }
    return true
  }
}
registerProcessor('orbital-dictation-capture', OrbitalDictationCapture)
`
const WORKLET_NAME = 'orbital-dictation-capture'

function sourceOrClose(ctx: AudioContext, stream: MediaStream): MediaStreamAudioSourceNode {
  try {
    return ctx.createMediaStreamSource(stream)
  } catch (error) {
    void ctx.close()
    throw error
  }
}

/**
 * An AudioContext at `WAV_RATE` fed by `stream`, where the browser can
 * resample the microphone itself; otherwise one at the device's rate, and
 * the recording is resampled on stop.
 */
function openContext(stream: MediaStream): { ctx: AudioContext; source: MediaStreamAudioSourceNode } {
  let ctx: AudioContext | undefined
  try {
    ctx = new AudioContext({ sampleRate: WAV_RATE })
  } catch {
    // No AudioContext at a chosen rate here.
  }
  if (ctx) {
    try {
      return { ctx, source: sourceOrClose(ctx, stream) }
    } catch {
      // This engine cannot feed a microphone into a context at another rate.
    }
  }
  ctx = new AudioContext()
  return { ctx, source: sourceOrClose(ctx, stream) }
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
    // A WebView may hand out a context suspended until it is resumed.
    ctx.resume().catch(() => {})
    await loadWorklet(ctx)
    node = new AudioWorkletNode(ctx, WORKLET_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      // A stereo microphone is mixed down to the one channel the worklet reads.
      channelCount: 1,
      channelCountMode: 'explicit',
    })
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop())
    void ctx?.close()
    throw error
  }
  const rate = ctx.sampleRate
  const maxFrames = Math.round((MAX_RECORDING_MS * rate) / 1000)
  const speech = createSpeechTracker(options.endOnPauseMs)

  let take = 0
  let chunks: Float32Array[] = []
  let frames = 0
  let level = 0
  let ended = false
  let interrupted = false
  let stopping = false
  let closed = false
  let onFlushed: (() => void) | null = null

  const command = (type: WorkletCommand['type']) => node.port.postMessage({ type, take } satisfies WorkletCommand)

  const end = (reason: Exclude<RecordingEnd, 'interrupted'>) => {
    if (ended) return
    ended = true
    options.onEnd(reason)
  }

  // Not guarded by `ended`: a take that already paused can still lose its microphone before the caller stops it.
  const interrupt = () => {
    if (closed || interrupted) return
    interrupted = true
    options.onEnd('interrupted')
  }

  node.port.onmessage = (event: MessageEvent<WorkletBatch>) => {
    const batch = event.data
    if (closed || batch.take !== take) return
    if (batch.flushed) onFlushed?.()
    // Past the limit nothing more is kept, whether or not the caller has stopped yet.
    const room = maxFrames - frames
    if (room <= 0 || batch.samples.length === 0) return
    const kept = batch.samples.length > room ? batch.samples.subarray(0, room) : batch.samples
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

  for (const track of stream.getAudioTracks()) track.addEventListener('ended', interrupt)
  // `interrupted` is Safari's state for a context taken by a call or another app; not in the DOM types.
  ctx.onstatechange = () => {
    const state: string = ctx.state
    if (state === 'interrupted' || state === 'closed') interrupt()
  }

  const close = () => {
    if (closed) return
    closed = true
    onFlushed = null
    node.port.onmessage = null
    ctx.onstatechange = null
    for (const track of stream.getAudioTracks()) track.removeEventListener('ended', interrupt)
    source.disconnect()
    node.disconnect()
    stream.getTracks().forEach((track) => track.stop())
    void ctx.close()
  }

  /** The worklet's partial batch of this take, received; or `FLUSH_TIMEOUT_MS` gone by. */
  const flush = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, FLUSH_TIMEOUT_MS)
      function done() {
        clearTimeout(timer)
        onFlushed = null
        resolve()
      }
      onFlushed = done
      command('flush')
    })

  return {
    level: () => (closed ? 0 : level),
    elapsedMs: () => (frames * 1000) / rate,
    restart() {
      if (closed || stopping) return
      take += 1
      command('take')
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
      if (closed || stopping) return null
      stopping = true
      await flush()
      if (closed) return null // cancelled while the flush was out
      close()
      const recorded = chunks
      chunks = []
      if (!speech.heard()) return null
      return encodeWav(await resample(concat(recorded, frames), rate), WAV_RATE)
    },
  }
}
