import { gradePercent, type EventUsage, type LimitWindow, type RejectedLimit } from '../../limits/logic.js';
import { record } from './protocol.js';

/** What Codex says of the plan's usage, as Orbital's windows. */

/** The limit everything but a few models counts against, by the id Codex gives it. */
const MAIN_LIMIT = 'codex';

const HOUR_MIN = 60;
const DAY_MIN = 24 * HOUR_MIN;

/** The windows other parts of Orbital know by name. */
const KNOWN: Record<number, { kind: string; label: string }> = {
  [5 * HOUR_MIN]: { kind: 'five_hour', label: '5-hour window' },
  [7 * DAY_MIN]: { kind: 'seven_day', label: 'Weekly' },
};

function windowName(minutes: number | null): string {
  if (minutes === null) return 'Usage limit';
  if (minutes % DAY_MIN === 0) return minutes === DAY_MIN ? 'Daily' : `${minutes / DAY_MIN}-day window`;
  return minutes % HOUR_MIN === 0 ? `${minutes / HOUR_MIN}-hour window` : `${minutes}-minute window`;
}

const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The windows of one of Codex's limits: a short one and a long one, either of which it may leave out. */
export function windowsOf(snapshot: unknown): LimitWindow[] {
  const it = record(snapshot);
  if (!it) return [];
  const id = typeof it.limitId === 'string' ? it.limitId : MAIN_LIMIT;
  const about = id === MAIN_LIMIT ? null : typeof it.limitName === 'string' && it.limitName !== '' ? it.limitName : id;
  return [it.primary, it.secondary].flatMap((value): LimitWindow[] => {
    const window = record(value);
    const percent = number(window?.usedPercent);
    if (!window || percent === null) return [];
    const minutes = number(window.windowDurationMins);
    const known = minutes !== null ? KNOWN[minutes] : undefined;
    const name = known?.label ?? windowName(minutes);
    const label = about === null ? name : `${name} · ${about}`;
    const resets = number(window.resetsAt);
    return [{
      // One of another limit is known by its label alone: it is not the plan's window of that length.
      kind: about === null ? known?.kind ?? label : label, label, percent,
      resetsAt: resets === null || resets <= 0 ? null : new Date(resets * 1000).toISOString(), severity: gradePercent(percent),
    }];
  });
}

/** All windows in the answer to `account/rateLimits/read`, the plan's own first. */
export function limitWindows(answer: unknown): LimitWindow[] {
  const it = record(answer);
  const byId = record(it?.rateLimitsByLimitId);
  if (!byId || Object.keys(byId).length === 0) return windowsOf(it?.rateLimits);
  const ids = Object.keys(byId).sort((a, b) => Number(b === MAIN_LIMIT) - Number(a === MAIN_LIMIT));
  return ids.flatMap((id) => windowsOf({ limitId: id, ...record(byId[id]) }));
}

const resetOf = ({ resetsAt }: LimitWindow): number | null => (resetsAt === null ? null : Date.parse(resetsAt));

export const usageOf = (window: LimitWindow): EventUsage =>
  ({ rateLimitType: window.kind, percent: window.percent, resetsAt: resetOf(window) });

/**
 * The window that stopped a turn: a used up one that has not begun anew, and
 * of several the one that ends last, since until then all it would go on with
 * is refused. Null where none is known.
 */
export function usedUp(windows: LimitWindow[], now: number): RejectedLimit | null {
  const full = windows.filter((window) => window.percent >= 100 && (resetOf(window) ?? Infinity) > now);
  const last = full.reduce<LimitWindow | null>((a, b) => (a !== null && (resetOf(a) ?? 0) >= (resetOf(b) ?? 0) ? a : b), null);
  return last && { resetsAt: resetOf(last), rateLimitType: last.kind };
}
