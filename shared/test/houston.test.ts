import { describe, expect, it } from 'vitest';
import { classOf, dependentsOf, waitsForClick, withoutStep, type HoustonStep } from '../src/houston.js';

const session = { id: 'x', title: 'X', cwd: '/x' };
const start: HoustonStep = { id: 's1', op: 'start_session', cwd: '/x', prompt: '', model: null, permissionMode: null, tagId: null, harness: null };
const pin: HoustonStep = { id: 's2', op: 'pin_session', session: { startedBy: 's1' }, pinned: true };
const end: HoustonStep = { id: 's3', op: 'end_session', session };
const open: HoustonStep = { id: 's4', op: 'open_session', session };

describe('waitsForClick', () => {
  it('runs a harmless step at once and a confirmed one never, whatever the setting', () => {
    expect(waitsForClick([open], false, 'ask')).toBe(false);
    expect(waitsForClick([end], true, 'run')).toBe(true);
  });

  it('lets work start without a click only by the setting and only when nothing was guessed', () => {
    expect(waitsForClick([start], true, 'run')).toBe(false);
    expect(waitsForClick([start], false, 'run')).toBe(true);
    expect(waitsForClick([start], true, 'ask')).toBe(true);
    expect(waitsForClick([{ ...start, permissionMode: 'bypassPermissions', modeSaid: true } as HoustonStep], true, 'run')).toBe(true);
  });

  it('always holds a list, and an operation without a class', () => {
    expect(waitsForClick([open, open], true, 'run')).toBe(true);
    expect(classOf({ op: 'something_new' as never })).toBe('confirm');
  });
});

describe('leaving a step out', () => {
  const tag: HoustonStep = { id: 't', op: 'create_tag', name: 'n' };
  const tagged: HoustonStep = { ...start, tagFrom: 't' };

  it('takes along what needs it, through a chain', () => {
    expect([...dependentsOf([tag, tagged, pin, end], 't')]).toEqual(['s1', 's2']);
    expect(withoutStep([start, pin, end], 's1')).toEqual([end]);
    expect(withoutStep([start, pin, end], 's2')).toEqual([start, end]);
  });
});
