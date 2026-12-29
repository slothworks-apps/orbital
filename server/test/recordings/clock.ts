import { vi } from 'vitest';
import type { Clock } from './replay.js';

/** When every replay begins. */
const BEGIN = Date.UTC(2026, 0, 1);

/**
 * Vitest's fake timers as the replay's clock: the date and every timer of the
 * code under test move only by the recorded times, so a delay the Runner
 * counts passes exactly where it passed in the recording. `setImmediate` stays
 * real: the replay settles by it. Undo with `vi.useRealTimers()`.
 */
export function fakeClock(): Clock {
  vi.useFakeTimers({ now: BEGIN, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  return {
    async advanceTo(t) {
      const ahead = BEGIN + t - Date.now();
      if (ahead > 0) await vi.advanceTimersByTimeAsync(ahead);
    },
  };
}
