import { beforeEach, describe, expect, it, vi } from 'vitest'

const { standingAgents, recordError } = vi.hoisted(() => ({ standingAgents: vi.fn(), recordError: vi.fn() }))
vi.mock('../lib/api', () => ({ api: { standingAgents }, ApiError: class ApiError extends Error { status = 0 } }))
vi.mock('../lib/errors', () => ({ reportError: vi.fn(), recordError }))

describe('the list of standing agents', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    standingAgents.mockReset()
    recordError.mockReset()
  })

  it('is read again after a failure, and each failure is recorded', async () => {
    const { loadAgents, useStanding } = await import('../store/standing')
    standingAgents.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
    loadAgents()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(standingAgents).toHaveBeenCalledTimes(2)
    expect(recordError).toHaveBeenCalledTimes(1)
    expect(useStanding.getState().agents).toEqual([])
  })

  it('gives up after a few tries, and records the last', async () => {
    const { loadAgents } = await import('../store/standing')
    standingAgents.mockRejectedValue(new Error('offline'))
    loadAgents()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(standingAgents.mock.calls.length).toBeLessThanOrEqual(5)
    expect(recordError).toHaveBeenCalledTimes(standingAgents.mock.calls.length)
  })
})
