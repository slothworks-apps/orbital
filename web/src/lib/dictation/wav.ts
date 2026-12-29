/** The rate whisper-server takes, and so the only rate a recording is written at. */
export const WAV_RATE = 16000

const HEADER_BYTES = 44
const BYTES_PER_SAMPLE = 2

/**
 * Samples in −1..1 as a mono 16-bit PCM WAV at `WAV_RATE`, what the Mac's
 * transcriber reads. Anything beyond full scale is clipped, not wrapped.
 */
export function encodeWav(samples: Float32Array, rate: typeof WAV_RATE): Blob {
  const dataBytes = samples.length * BYTES_PER_SAMPLE
  const out = new DataView(new ArrayBuffer(HEADER_BYTES + dataBytes))
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  out.setUint32(4, HEADER_BYTES - 8 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  out.setUint32(16, 16, true) // the fmt chunk's size
  out.setUint16(20, 1, true) // PCM
  out.setUint16(22, 1, true) // mono
  out.setUint32(24, rate, true)
  out.setUint32(28, rate * BYTES_PER_SAMPLE, true)
  out.setUint16(32, BYTES_PER_SAMPLE, true)
  out.setUint16(34, BYTES_PER_SAMPLE * 8, true)
  ascii(36, 'data')
  out.setUint32(40, dataBytes, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0))
    out.setInt16(HEADER_BYTES + i * BYTES_PER_SAMPLE, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true)
  }
  return new Blob([out.buffer], { type: 'audio/wav' })
}

/** How long a WAV of `size` bytes, as `encodeWav` writes it, plays. */
export function wavDurationMs(size: number): number {
  return (Math.max(0, size - HEADER_BYTES) / BYTES_PER_SAMPLE / WAV_RATE) * 1000
}
