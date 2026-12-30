import { describe, expect, it } from 'vitest';
import { CAPABILITIES, NO_CAPABILITIES, sessionHas } from '../src/providers.js';

describe('sessionHas', () => {
  it('gives a session from an Orbital older than the field everything', () => {
    for (const c of CAPABILITIES) {
      expect(sessionHas({}, c)).toBe(true);
      expect(sessionHas({ capabilities: null }, c)).toBe(true);
    }
  });

  it('goes by the field where there is one, and reads a capability it does not name as had', () => {
    expect(sessionHas({ capabilities: NO_CAPABILITIES }, 'fork')).toBe(false);
    expect(sessionHas({ capabilities: { fork: false } }, 'fork')).toBe(false);
    expect(sessionHas({ capabilities: { fork: false } }, 'rewind')).toBe(true);
  });
});
