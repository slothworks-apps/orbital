import { useEffect } from 'react'
import { create } from 'zustand'
import type { DictationStatus } from '@orbital/shared/dictation'
import { dictationApi } from '../../lib/dictation/api'

/**
 * Each machine's dictation status as the phone last read it (`GET
 * /api/dictation`, routed to that machine by `?machine=`; spec
 * 2026-12-29-voice-dictation-design § Phone). "Ready" is what the mic
 * follows; a model on another Mac of the group does not count. Read when a
 * composer with the switch on shows that machine's session, and again on
 * every mic press, which also warms its transcriber.
 */
export const useMachineDictation = create<{ byMachine: Record<string, DictationStatus> }>(() => ({ byMachine: {} }))

const inFlight = new Map<string, Promise<void>>()

/** `machine` null: the default member, as a request naming none goes. */
const keyOf = (machine: string | null) => machine ?? ''

/** Reads `machine`'s status; a failed read keeps the last answer. */
export function readMachineDictation(machine: string | null): Promise<void> {
  const key = keyOf(machine)
  const running = inFlight.get(key)
  if (running) return running
  const read = dictationApi
    .status(machine)
    .then((status) => {
      useMachineDictation.setState((s) => ({ byMachine: { ...s.byMachine, [key]: status } }))
    })
    .catch(() => {
      // The machine away, or restarting: what was read last stands.
    })
    .finally(() => inFlight.delete(key))
  inFlight.set(key, read)
  return read
}

/** `machine`'s status while `on` (null: the default member's), read each time it turns on or the machine changes; null until it answered. */
export function useMachineDictationStatus(machine: string | null, on: boolean): DictationStatus | null {
  const status = useMachineDictation((s) => s.byMachine[keyOf(machine)] ?? null)
  useEffect(() => {
    if (on) void readMachineDictation(machine)
  }, [machine, on])
  return on ? status : null
}
