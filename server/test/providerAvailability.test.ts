import { expect, it } from 'vitest';
import { ProviderAvailability } from '../src/providers/availability.js';
import type { ProviderCheck, ProviderDriver } from '../src/providers/types.js';
import { fakeDriver } from './fakeDriver.js';

const settled = () => new Promise((resolve) => { setImmediate(resolve); });
const READY: ProviderCheck = { status: 'ready', models: [] };

/** One provider that is asked, beside one that is not, on a clock of the test's own. */
function stage() {
  const s = { now: 0, asked: 0, off: null as string | null, answer: (_check: ProviderCheck) => {} };
  const slow: ProviderDriver = {
    ...fakeDriver('slow'),
    off: () => s.off,
    check: () => { s.asked += 1; return new Promise((resolve) => { s.answer = resolve; }); },
  };
  const of = new ProviderAvailability({ list: () => [fakeDriver('plain'), slow] }, { now: () => s.now, listWaitMs: 5 });
  const statuses = async (opts?: { refresh?: boolean }) => (await of.list(opts)).map(({ status }) => status);
  return { s, of, statuses };
}

it('a list does not wait for a provider that hangs, nor starts it again', async () => {
  const { s, statuses } = stage();
  expect(await statuses()).toEqual(['ready', 'checking']);
  expect(await statuses()).toEqual(['ready', 'checking']);
  expect(s.asked).toBe(1);
  s.answer(READY);
  await settled();
  expect(await statuses()).toEqual(['ready', 'ready']);
});

it('a yes is believed for longer than a no, and neither once asked to look again', async () => {
  const { s, of, statuses } = stage();
  const ask = async (check: ProviderCheck, opts?: { refresh?: boolean }) => {
    const listed = opts ? of.list(opts) : of.of('slow');
    await settled();
    s.answer(check);
    await listed;
  };
  await ask({ status: 'not_found', message: 'none' });
  s.now += 60_000;
  await ask(READY);
  expect(s.asked).toBe(2);
  s.now += 60_000;
  expect(await statuses()).toEqual(['ready', 'ready']);
  expect(s.asked).toBe(2);
  await ask(READY, { refresh: true });
  expect(s.asked).toBe(3);
});

it('one switched off is not asked, and an answer from before a change is not kept', async () => {
  const { s, of, statuses } = stage();
  const before = of.of('slow');
  const { answer } = s;
  of.forget();
  answer(READY);
  expect(await before).toMatchObject({ status: 'ready' });
  expect(await statuses()).toEqual(['ready', 'checking']);
  s.off = 'It is off.';
  expect((await of.list())[1]).toMatchObject({ status: 'off', message: 'It is off.' });
  expect(s.asked).toBe(2);
});

it('says what program was found, also of one too old, and how large a context a model was measured to have', async () => {
  const MODEL = { id: 'm', name: 'M', description: '', isDefault: true, efforts: [], defaultEffort: null, takesImages: false };
  let check: ProviderCheck = { status: 'too_old', message: 'Too old.', program: { path: '/bin/x', version: '0.9.0' } };
  const of = new ProviderAvailability(
    { list: () => [{ ...fakeDriver('x'), lowestVersion: '1.0.0', check: async () => check }] },
    { contextWindows: () => ({ m: 1000 }) },
  );
  expect(await of.of('x')).toMatchObject({ status: 'too_old', program: { path: '/bin/x', version: '0.9.0' }, lowestVersion: '1.0.0', models: null });
  check = { status: 'ready', models: [MODEL, { ...MODEL, id: 'n' }] };
  expect((await of.list({ refresh: true }))[0]).toMatchObject({ program: null, models: [{ id: 'm', contextWindow: 1000 }, { id: 'n', contextWindow: null }] });
});
