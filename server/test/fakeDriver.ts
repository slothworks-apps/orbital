import { CAPABILITIES, type Capabilities, type Capability } from '@orbital/shared/providers';
import type { DriverHost, DriverSession, DriverStart, ProviderDriver } from '../src/providers/types.js';

/** A provider that exists only in tests: it records what it was started with, and says only what a test has its host say. */
export function fakeDriver(id: string, lacks: readonly Capability[] = []): ProviderDriver & { starts: DriverStart[]; hosts: DriverHost[] } {
  const starts: DriverStart[] = [];
  const hosts: DriverHost[] = [];
  return {
    id,
    capabilities: Object.fromEntries(CAPABILITIES.map((c) => [c, !lacks.includes(c)])) as Capabilities,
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
