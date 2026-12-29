import { describe, expect, it } from 'vitest'
import { encodeWav } from '../lib/dictation/wav'

async function view(blob: Blob): Promise<DataView> {
  return new DataView(await blob.arrayBuffer())
}

function text(v: DataView, at: number, length: number): string {
  return String.fromCharCode(...Array.from({ length }, (_, i) => v.getUint8(at + i)))
}

describe('encodeWav', () => {
  it('writes a 16 kHz mono 16-bit PCM header', async () => {
    const samples = new Float32Array(10)
    const blob = encodeWav(samples, 16000)
    const v = await view(blob)
    expect(blob.type).toBe('audio/wav')
    expect(v.byteLength).toBe(44 + samples.length * 2)
    expect(text(v, 0, 4)).toBe('RIFF')
    expect(v.getUint32(4, true)).toBe(v.byteLength - 8)
    expect(text(v, 8, 4)).toBe('WAVE')
    expect(text(v, 12, 4)).toBe('fmt ')
    expect(v.getUint32(16, true)).toBe(16)
    expect(v.getUint16(20, true)).toBe(1) // PCM
    expect(v.getUint16(22, true)).toBe(1) // mono
    expect(v.getUint32(24, true)).toBe(16000)
    expect(v.getUint32(28, true)).toBe(16000 * 2) // byte rate
    expect(v.getUint16(32, true)).toBe(2) // block align
    expect(v.getUint16(34, true)).toBe(16)
    expect(text(v, 36, 4)).toBe('data')
    expect(v.getUint32(40, true)).toBe(samples.length * 2)
  })

  it('writes samples little-endian and clips beyond full scale', async () => {
    const v = await view(encodeWav(new Float32Array([0, 1, -1, 1.2, -1.2, 0.5]), 16000))
    const at = (i: number) => v.getInt16(44 + i * 2, true)
    expect(at(0)).toBe(0)
    expect(at(1)).toBe(32767)
    expect(at(2)).toBe(-32768)
    expect(at(3)).toBe(32767)
    expect(at(4)).toBe(-32768)
    expect(at(5)).toBe(Math.round(0.5 * 32767))
  })

  it('writes an empty recording as a header alone', async () => {
    const v = await view(encodeWav(new Float32Array(0), 16000))
    expect(v.byteLength).toBe(44)
    expect(v.getUint32(40, true)).toBe(0)
  })
})
