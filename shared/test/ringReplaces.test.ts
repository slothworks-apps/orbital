import { describe, expect, it } from 'vitest';
import { RING_REPLACES_MS, RingReplaces } from '../src/alerts.js';

describe('RingReplaces', () => {
  it('covers the session\'s ordinary notification after a ring, for a while', () => {
    const r = new RingReplaces();
    expect(r.rang('s1', 1_000)).toBe(false);
    expect(r.covered('s1', 1_000 + RING_REPLACES_MS)).toBe(true);
    expect(r.covered('s1', 1_001 + RING_REPLACES_MS)).toBe(false);
    expect(r.covered('s2', 1_500)).toBe(false);
    expect(r.covered(null, 1_500)).toBe(false);
  });

  it('says to take back an ordinary notification shown just before the ring, once', () => {
    const r = new RingReplaces();
    r.showed('s1', 1_000);
    r.showed('s2', 1_000);
    expect(r.rang('s1', 1_000 + RING_REPLACES_MS)).toBe(true);
    expect(r.rang('s1', 1_001 + RING_REPLACES_MS)).toBe(false);
    expect(r.rang('s2', 1_001 + RING_REPLACES_MS)).toBe(false);
  });
});
