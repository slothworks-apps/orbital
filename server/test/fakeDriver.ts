import { CAPABILITIES, type Capabilities, type Capability } from '@orbital/shared/providers';
import type { DriverHost, DriverSession, DriverStart, ProviderDriver } from '../src/providers/types.js';

/** A provider that exists only in tests: it records what it was started with, and says nothing. */
export function fakeDriver(id: string, lacks: readonly Capability[] = []): ProviderDriver & { starts: DriverStart[] } {
  const starts: DriverStart[] = [];
  return {
    id,
    capabilities: Object.fromEntries(CAPABILITIES.map((c) => [c, !lacks.includes(c)])) as Capabilities,
    starts,
    start(start: DriverStart, _host: DriverHost): DriverSession {
      starts.push(start);
      let exit = () => {};
      const exited = new Promise<void>((resolve) => { exit = resolve; });
      return { exited, send: () => {}, interrupt: async () => {}, close: () => exit(), kill: () => exit() };
    },
  };
}
