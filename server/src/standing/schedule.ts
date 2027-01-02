/** When a standing agent is next due (spec 2027-01-02-standing-agents-design § A round). Pure. */

import type { Hours, RoundEnd, StandingDraft, Wake } from '@orbital/shared/standing';

export interface LastRound {
  startedAt: number;
  endedAt: number | null;
  end: RoundEnd | null;
}

const MINUTE = 60_000;
/** The longest pause of an agent that works all the time and finds nothing new. */
const IDLE_MAX_MINUTES = 30;

/** `HH:MM` on the day `offset` days from `from`, in local time: a day is not always 24 hours. */
function onDay(from: number, offset: number, time: string): Date {
  const [hours, minutes] = time.split(':').map(Number);
  const date = new Date(from);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  date.setHours(hours, minutes);
  return date;
}

/** The first of `times` on one of `days` after `after`. */
function nextAt(times: readonly string[], days: readonly number[], after: number): number {
  let next = Infinity;
  // Eight days: today's times may all be over, and the day chosen is a week off.
  for (let offset = 0; offset <= 8 && next === Infinity; offset++) {
    for (const time of times) {
      const date = onDay(after, offset, time);
      if (date.getTime() > after && days.includes(date.getDay() || 7)) next = Math.min(next, date.getTime());
    }
  }
  return next;
}

function dueOf(wake: Wake, scheduledAt: number, last: LastRound | null, quietInRow: number): number {
  switch (wake.kind) {
    case 'every': return last ? last.startedAt + wake.minutes * MINUTE : scheduledAt;
    // From the last round or the last change of the schedule, whichever is later: a change never brings a time forward.
    case 'at': return nextAt(wake.times, wake.days, Math.max(last?.startedAt ?? scheduledAt, scheduledAt));
    case 'always': {
      if (!last) return scheduledAt;
      const idle = quietInRow === 0 ? 0 : Math.min(IDLE_MAX_MINUTES, 2 ** (quietInRow - 1));
      return (last.endedAt ?? last.startedAt) + idle * MINUTE;
    }
    case 'manual': return Infinity;
  }
}

const clock = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

/** Whether `at` is inside the hours. The same start and end is the whole day. */
export function within(hours: Hours | null, at: number): boolean {
  if (!hours || hours.from === hours.to) return true;
  const now = clock(at);
  return hours.from < hours.to ? now >= hours.from && now < hours.to : now >= hours.from || now < hours.to;
}

/**
 * When it is next due: `now` or earlier when it is due already, null when
 * nothing wakes it. Wakings missed while the device slept are one, since each
 * is counted from the last round. Outside its hours it is held to their start.
 * `scheduledAt` is when its wakings were last set: creation, a change of them
 * or a resume.
 */
export function nextDue(
  agent: Pick<StandingDraft, 'wakes' | 'hours'> & { scheduledAt: number }, last: LastRound | null, quietInRow: number, now: number,
): number | null {
  const due = Math.min(...agent.wakes.map((wake) => dueOf(wake, agent.scheduledAt, last, quietInRow)));
  if (!Number.isFinite(due)) return null;
  const starts = Math.max(due, now);
  return within(agent.hours, starts) ? due : nextAt([agent.hours!.from], [1, 2, 3, 4, 5, 6, 7], starts);
}
