import { CAPABILITIES, type Capabilities, type Capability } from '@orbital/shared/providers';
import type { DriverModes } from '../src/providers/modes.js';
import type { DriverHost, DriverSession, DriverStart, ProviderDriver } from '../src/providers/types.js';

/** Its own words, and one of Claude's with a meaning of its own. */
const FAKE_MODES: DriverModes = {
  list: [
    { id: 'look', name: 'Look', description: 'Changes nothing.', asksFor: null, neverAsks: false, family: 'plan' },
    { id: 'auto', name: 'Auto', description: 'Works in the folder.', asksFor: 'Asks before it leaves it.', neverAsks: false, family: 'sandbox' },
  ],
  default: 'auto',
  mostCareful: 'look',
};

/** A provider that exists only in tests: it records what it was started with, and says only what a test has its host say. */
export function fakeDriver(id: string, lacks: readonly Capability[] = []): ProviderDriver & { starts: DriverStart[]; hosts: DriverHost[] } {
  const starts: DriverStart[] = [];
  const hosts: DriverHost[] = [];
  return {
    id,
    name: id,
    capabilities: Object.fromEntries(CAPABILITIES.map((c) => [c, !lacks.includes(c)])) as Capabilities,
    modes: FAKE_MODES,
    starts,
    hosts,
    start(start: DriverStart, host: DriverHost): DriverSession {
      starts.push(start);
      hosts.push(host);
      let exit = () => {};
      const exited = new Promise<void>((resolve) => { exit = resolve; });
      return { exited, send: () => {}, interrupt: async () => {}, close: () => exit(), kill: () => exit() };
    },
  };
}
