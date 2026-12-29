import {
  NO_CAPABILITIES, UNSUPPORTED_BY_PROVIDER, type ApiProvider, type Capabilities, type Capability,
} from '@orbital/shared/providers';
import type { DriverModes } from './modes.js';
import type { ProviderDriver } from './types.js';

/** What a provider can do, as whoever only asks about it needs it. */
export type ProviderAbilities = Pick<ProviderRegistry, 'capabilitiesOf' | 'refusal'>;

/** An operation a session's provider lacks, or any at all on a provider this Orbital does not know. */
export class ProviderRefusal extends Error {
  readonly code = UNSUPPORTED_BY_PROVIDER;
  /**
   * Fastify answers a thrown error with this status. Not a conflict: clients
   * read one as a session that has moved on, and phones already out there say
   * nothing of it.
   */
  readonly statusCode = 422;

  constructor(readonly provider: string, operation: string, known: boolean) {
    super(known
      ? `${operation} is not available in this session: it runs on "${provider}", which does not support it.`
      : `${operation} is not available in this session: it runs on "${provider}", which this version of Orbital does not know.`);
    this.name = 'ProviderRefusal';
  }
}

/**
 * The drivers this server has, by the provider a session's row names. A row
 * can name one that is not here: a newer Orbital wrote it. Nothing stands in
 * for the missing driver, since that would start another agent on the
 * session's conversation.
 */
export class ProviderRegistry {
  private readonly drivers: ReadonlyMap<string, ProviderDriver>;

  constructor(drivers: readonly ProviderDriver[]) {
    this.drivers = new Map(drivers.map((driver) => [driver.id, driver]));
  }

  /** The provider's driver; throws `ProviderRefusal`, naming `operation`, where there is none. */
  driver(provider: string, operation: string): ProviderDriver {
    const driver = this.drivers.get(provider);
    if (!driver) throw new ProviderRefusal(provider, operation, false);
    return driver;
  }

  /** The providers sessions can run on. */
  list(): ApiProvider[] {
    return [...this.drivers.values()].map(({ id, capabilities, modes }) => ({
      id, capabilities, modes: { list: modes.list, default: modes.default, mostCareful: modes.mostCareful },
    }));
  }

  /** The provider's permission modes, or null where there is no driver. */
  modesOf(provider: string): DriverModes | null {
    return this.drivers.get(provider)?.modes ?? null;
  }

  /** Whether a value names one of the provider's permission modes. */
  hasMode(provider: string, mode: unknown): mode is string {
    return this.modesOf(provider)?.list.some(({ id }) => id === mode) === true;
  }

  capabilitiesOf(provider: string): Capabilities {
    return this.drivers.get(provider)?.capabilities ?? NO_CAPABILITIES;
  }

  /**
   * Why the provider's sessions cannot be asked for `operation`, or null when
   * they can. Without a capability, the operation is one every driver has.
   */
  refusal(provider: string, operation: string, capability?: Capability): ProviderRefusal | null {
    const driver = this.drivers.get(provider);
    if (!driver) return new ProviderRefusal(provider, operation, false);
    if (capability && !driver.capabilities[capability]) return new ProviderRefusal(provider, operation, true);
    return null;
  }
}
