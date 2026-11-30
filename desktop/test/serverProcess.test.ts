import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdoptedServer } from '../src/lib/serverProcess';

describe('an adopted server', () => {
  afterEach(() => vi.useRealTimers());

  it('reports its death once, with no code, when its pid is gone', () => {
    vi.useFakeTimers();
    let alive = true;
    const server = new AdoptedServer(42, () => alive, 10);
    const exit = vi.fn();
    server.on('exit', exit);
    vi.advanceTimersByTime(50);
    expect(exit).not.toHaveBeenCalled();
    alive = false;
    vi.advanceTimersByTime(50);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(null);
  });
});
