import {
  NO_CAPABILITIES, UNSUPPORTED_BY_PROVIDER, providerNameOf, type Capabilities, type Capability,
} from '@orbital/shared/providers';
import type { DriverModes } from './modes.js';
import type { DriverHistory, ProviderDriver } from './types.js';

/** What a provider can do, as whoever only asks about it needs it. */
export type ProviderAbilities = Pick<ProviderRegistry, 'capabilitiesOf' | 'refusal'>;

/** An operation a session's provider lacks, or any at all on one that is switched off or that this Orbital does not know. */
export class ProviderRefusal extends Error {
  readonly code = UNSUPPORTED_BY_PROVIDER;
  /**
   * Fastify answers a thrown error with this status. Not a conflict: clients
   * read one as a session that has moved on, and phones already out there say
   * nothing of it.
   */
  readonly statusCode = 422;

  constructor(readonly provider: string, operation: string, known: boolean, off: string | null = null) {
    super(off !== null
      ? `${operation} is not available in this session. ${off}`
      : known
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

  /** The provider's driver, for `operation`; throws the refusal that names it where nothing may be started. */
  driver(provider: string, operation: string): ProviderDriver {
    const refusal = this.refusal(provider, operation);
    if (refusal) throw refusal;
    return this.drivers.get(provider)!;
  }

  /** Whether there is a driver for the provider, switched off or not. */
  has(provider: string): boolean {
    return this.drivers.has(provider);
  }

  /** Every driver there is, switched off or not: for what only looks. */
  list(): ProviderDriver[] {
    return [...this.drivers.values()];
  }

  /** The provider's own store of its conversations, or null where Orbital reads them from a file, or there is no driver. */
  historyOf(provider: string): DriverHistory | null {
    return this.drivers.get(provider)?.history ?? null;
  }

  /** The provider's permission modes, or null where there is no driver. */
  modesOf(provider: string): DriverModes | null {
    return this.drivers.get(provider)?.modes ?? null;
  }

  /** Whether a value names one of the provider's permission modes. */
  hasMode(provider: string, mode: unknown): mode is string {
    return this.modesOf(provider)?.list.some(({ id }) => id === mode) === true;
  }

  /** What to call the provider, one there is no driver for too. */
  nameOf(provider: string): string {
    return providerNameOf(provider, this.drivers.get(provider)?.name);
  }

  /** The tool the provider's agent asks the user with, or undefined where it has none. */
  questionToolOf(provider: string): string | undefined {
    return this.drivers.get(provider)?.questionTool;
  }

  /** Whether what a session may write is set when its process starts (`ProviderDriver.fencesAtStart`). */
  fencesAtStart(provider: string): boolean {
    return this.drivers.get(provider)?.fencesAtStart === true;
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
    const off = driver.off?.() ?? null;
    if (off !== null) return new ProviderRefusal(provider, operation, true, off);
    if (capability && !driver.capabilities[capability]) return new ProviderRefusal(provider, operation, true);
    return null;
  }
}
