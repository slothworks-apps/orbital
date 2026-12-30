import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TerminalSession, TerminalSessions } from '../src/providers/types.js';
import { ProviderTerminals, RECHECK_OPEN_MS } from '../src/watcher/providerTerminals.js';

afterEach(() => { vi.useRealTimers(); });

const session = (id: string, state: TerminalSession['state'] = 'working', written: number | null = state === 'closed' ? null : 0): TerminalSession => ({
  providerSessionId: id, name: null, firstPrompt: 'hi', cwd: '/p', model: null, headless: false,
  createdAt: '2026-12-29T10:00:00.000Z', updatedAt: '2026-12-29T10:00:00.000Z', state, written,
});

/** A provider whose every answer is given by hand. */
function watched() {
  const asked: { ids?: string[]; answer: (found: TerminalSession[]) => Promise<void>; fail: () => Promise<void> }[] = [];
  let tell: (ids: string[]) => void = () => {};
  const open = new Map<string, 'working' | 'open'>();
  const written = new Map<string, number>();
  const failed = vi.fn();
  const changed = vi.fn();
  const sessions: TerminalSessions = {
    list: ({ ids } = {}) => new Promise((resolve, reject) => {
      asked.push({ ids, answer: (found) => {
        resolve(found);
        return settled();
      }, fail: () => {
        reject(new Error('gone away'));
        return settled();
      } });
    }),
    stillOpen: ({ ids }) => Promise.resolve(new Map([...open].filter(([id]) => ids.includes(id)).map(([id, state]) => [id, { state, written: written.get(id) ?? 0 }]))),
    watch: (_dir, onChange) => {
      tell = onChange;
      return () => {};
    },
  };
  const terminals = new ProviderTerminals({
    sessions, claudeDirId: 2, changed, onError: failed,
    index: (found) => new Map(found.map(({ providerSessionId: id }) => [id, id])),
  });
  terminals.watch();
  return { asked, open, written, changed, failed, terminals, tell: (...ids: string[]) => tell(ids) };
}
const settled = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

describe('the sessions of another provider’s programs', () => {
  it('are asked about once for all that changed while the last answer was on its way', async () => {
    const { asked, changed, terminals, tell } = watched();
    terminals.scan();
    await settled();
    await asked[0].answer([session('a'), session('b')]);
    tell('a');
    await settled();
    tell('a');
    tell('b');
    tell('a', 'c');
    await settled();
    expect(asked).toHaveLength(2);
    await asked[1].answer([session('a')]);
    expect(asked).toHaveLength(3);
    expect(asked[2].ids).toEqual(['a', 'b', 'c']);
    await asked[2].answer([session('a'), session('b')]);
    expect(changed.mock.calls).toEqual([[['a']], [['a', 'b']]]);
    terminals.close();
  });

  it('are on the clock asked about only when one was let go or its turn is over', async () => {
    vi.useFakeTimers();
    const { asked, open, terminals } = watched();
    terminals.scan();
    await settled();
    await asked[0].answer([session('a'), session('b')]);
    open.set('a', 'working').set('b', 'working');
    await vi.advanceTimersByTimeAsync(RECHECK_OPEN_MS * 3);
    expect(asked).toHaveLength(1);
    open.delete('b');
    await vi.advanceTimersByTimeAsync(RECHECK_OPEN_MS);
    expect(asked[1].ids).toEqual(['b']);
    await asked[1].answer([session('b', 'closed')]);
    expect(terminals.all().map(({ sessionId, status }) => [sessionId, status])).toEqual([['a', 'working']]);
    open.set('a', 'open');
    await vi.advanceTimersByTimeAsync(RECHECK_OPEN_MS);
    expect(asked[2].ids).toEqual(['a']);
    await asked[2].answer([session('a', 'open')]);
    expect(terminals.get('a')?.status).toBe('idle');
    terminals.close();
  });

  it('have a whole turn between two looks told of, and more to read while they work, with no question asked', async () => {
    vi.useFakeTimers();
    const { asked, open, written, changed, terminals } = watched();
    terminals.scan();
    await settled();
    await asked[0].answer([session('a', 'open'), session('b')]);
    open.set('a', 'open').set('b', 'working');
    written.set('a', 1).set('b', 1);
    await vi.advanceTimersByTimeAsync(RECHECK_OPEN_MS);
    expect(changed.mock.calls).toEqual([[['b']]]);
    expect(asked[1].ids).toEqual(['a']);
    await asked[1].answer([session('a', 'open', 1)]);
    expect(changed.mock.calls[1]).toEqual([['a']]);
    await vi.advanceTimersByTimeAsync(RECHECK_OPEN_MS);
    expect(asked).toHaveLength(2);
    expect(changed).toHaveBeenCalledTimes(2);
    terminals.close();
  });

  it('are told of although the first question about what was written failed, or was another’s', async () => {
    vi.useFakeTimers();
    const { asked, open, written, changed, failed, terminals } = watched();
    terminals.scan();
    await settled();
    await asked[0].answer([session('a', 'open')]);
    open.set('a', 'open');
    written.set('a', 1);
    await vi.advanceTimersByTimeAsync(RECHECK_OPEN_MS);
    await asked[1].fail();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RECHECK_OPEN_MS);
    await asked[2].answer([session('a', 'open', 1)]);
    expect(changed.mock.calls).toEqual([[['a']]]);
    // A rescan for the sake of another session.
    terminals.scan();
    await settled();
    await asked[3].answer([session('a', 'open', 2)]);
    expect(changed.mock.calls).toEqual([[['a']], [['a']]]);
    terminals.close();
  });
});
