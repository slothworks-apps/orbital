import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkDraft, withDefaults, type Hours, type Wake } from '@orbital/shared/standing';
import { nextDue, type LastRound } from '../src/standing/schedule.js';

const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Europe/Prague'; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

// 2027-01-04 is a Monday.
const at = (day: string, time: string) => new Date(`${day}T${time}:00`).getTime();
const MIN = 60_000;
const round = (startedAt: number, over: Partial<LastRound> = {}): LastRound => ({ startedAt, endedAt: startedAt + 5 * MIN, end: 'left', ...over });
const due = (wakes: Wake[], last: LastRound | null, now: number, o: { hours?: Hours; scheduledAt?: number; quiet?: number } = {}) =>
  nextDue({ wakes, hours: o.hours ?? null, scheduledAt: o.scheduledAt ?? at('2027-01-01', '00:00') }, last, o.quiet ?? 0, now);
const HOURLY: Wake = { kind: 'every', minutes: 60 };
const WORKDAYS: Wake = { kind: 'at', times: ['08:00'], days: [1, 2, 3, 4, 5] };
const DAILY = (time: string): Wake => ({ kind: 'at', times: [time], days: [1, 2, 3, 4, 5, 6, 7] });

describe('when a standing agent is due', () => {
  it('every: counts from the last start, and missed ones become one', () => {
    const now = at('2027-01-04', '13:20');
    expect(due([HOURLY], round(at('2027-01-04', '10:00')), now)).toBeLessThanOrEqual(now);
    expect(due([HOURLY], round(now), now)).toBe(at('2027-01-04', '14:20'));
    expect(due([HOURLY], null, now, { scheduledAt: now })).toBe(now);
  });

  it('at: the next chosen day and time', () => {
    const saturday = at('2027-01-09', '09:00');
    expect(due([WORKDAYS], round(at('2027-01-08', '08:00')), saturday)).toBe(at('2027-01-11', '08:00'));
    expect(due([{ kind: 'at', times: ['17:00', '08:00'], days: [6] }], null, saturday, { scheduledAt: saturday })).toBe(at('2027-01-09', '17:00'));
  });

  it('at: one made at 9:00 does not catch up the 8:00 before it', () => {
    const now = at('2027-01-04', '09:00');
    expect(due([DAILY('08:00')], null, now, { scheduledAt: now })).toBe(at('2027-01-05', '08:00'));
  });

  it('at: a time missed while the computer slept is due now, once', () => {
    const now = at('2027-01-06', '11:00');
    expect(due([DAILY('08:00')], round(at('2027-01-03', '08:00')), now)).toBeLessThanOrEqual(now);
    expect(due([DAILY('08:00')], round(now), now)).toBe(at('2027-01-07', '08:00'));
  });

  it.each(['2027-03-28', '2027-10-31'])('at 02:30 wakes once on %s, when the clock changes', (day) => {
    const first = due([DAILY('02:30')], round(new Date(`${day}T00:10:00`).getTime()), new Date(`${day}T00:10:00`).getTime())!;
    expect(new Date(first).getDate()).toBe(Number(day.slice(-2)));
    const second = due([DAILY('02:30')], round(first), first)!;
    expect(new Date(second).getDate()).not.toBe(Number(day.slice(-2)));
  });

  it('hours over midnight: due inside, held to their start outside', () => {
    const hours = { from: '22:00', to: '07:00' };
    const night = at('2027-01-04', '23:10');
    expect(due([HOURLY], round(at('2027-01-04', '22:05')), night, { hours })).toBeLessThanOrEqual(night);
    const noon = at('2027-01-05', '12:00');
    expect(due([HOURLY], round(at('2027-01-05', '06:30')), noon, { hours })).toBe(at('2027-01-05', '22:00'));
    expect(due([HOURLY], round(at('2027-01-05', '06:30')), at('2027-01-05', '06:40'), { hours })).toBe(at('2027-01-05', '22:00'));
  });

  it('always: at once after a round that left something, later and later after nothing', () => {
    const last = round(at('2027-01-04', '10:00'));
    const wait = (quiet: number) => (due([{ kind: 'always' }], last, last.endedAt!, { quiet })! - last.endedAt!) / MIN;
    expect([0, 1, 2, 3, 6, 20].map(wait)).toEqual([0, 1, 2, 4, 30, 30]);
  });

  it('several wakes: the earliest wins; by hand alone it never comes', () => {
    const now = at('2027-01-04', '07:30');
    expect(due([HOURLY, WORKDAYS, { kind: 'manual' }], round(now), now)).toBe(at('2027-01-04', '08:00'));
    expect(due([{ kind: 'manual' }], null, now)).toBeNull();
  });
});

describe('a draft', () => {
  const good = withDefaults({ name: 'Feedback', mission: 'Read it.', cwd: '/work', claudeDirId: 1 });
  it('is whole with its defaults', () => {
    expect(good).toMatchObject({ wakes: [{ kind: 'at', times: ['08:00'] }], hours: null, reserve: 30, mostWaiting: 5, roundMinutes: 120, notify: true, may: [] });
    expect(checkDraft(good)).toBeNull();
  });
  it.each([
    [{ name: ' ' }], [{ mission: '' }], [{ cwd: 'work' }], [{ wakes: [] }], [{ wakes: [{ kind: 'every', minutes: 5 }] }],
    [{ wakes: [{ kind: 'at', times: ['24:00'], days: [1] }] }], [{ wakes: [{ kind: 'at', times: ['08:00'], days: [] }] }],
    [{ wakes: [{ kind: 'soon' }] }], [{ hours: { from: '9', to: '10:00' } }], [{ reserve: 100 }], [{ mostWaiting: 0 }], [{ roundMinutes: 1 }], [{ may: [3] }],
  ])('is refused in words: %j', (over) => {
    expect(checkDraft({ ...good, ...over } as never)).toMatch(/\.$/);
  });
});
