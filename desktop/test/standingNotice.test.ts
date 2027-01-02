import { describe, expect, it } from 'vitest';
import { standingNotice } from '../src/lib/standingNotice';

const agent = { id: 'a1', name: 'Shop · feedback', notify: true };
const result = { id: 'r1', title: 'The basket keeps the discount' };
const frame = { topic: 'standing', event: 'result', agent, result };

describe('standingNotice', () => {
  it('says whose result came and what it is', () => {
    expect(standingNotice(frame, {})).toEqual({ title: 'Shop · feedback', body: 'The basket keeps the discount', agentId: 'a1' });
  });

  it('is silent when the agent or Orbital is told to be', () => {
    expect(standingNotice({ ...frame, agent: { ...agent, notify: false } }, {})).toBeNull();
    expect(standingNotice(frame, { notify_standing: 'false' })).toBeNull();
  });

  it('is silent for a waking, a round that ended, another topic and anything malformed', () => {
    expect(standingNotice({ topic: 'standing', event: 'upsert', agent }, {})).toBeNull();
    expect(standingNotice({ ...frame, topic: 'sessions' }, {})).toBeNull();
    expect(standingNotice({ ...frame, result: null }, {})).toBeNull();
    expect(standingNotice('x', {})).toBeNull();
  });
});
