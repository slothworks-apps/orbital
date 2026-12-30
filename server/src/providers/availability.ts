import type { ApiProvider } from '@orbital/shared/providers';
import { learnedContextWindow } from '../models/catalog.js';
import type { ProviderRegistry } from './registry.js';
import type { ProviderCheck, ProviderDriver } from './types.js';

/** How long an answer that a provider is ready is believed: its models and modes change with an update of it. */
const READY_FOR_MS = 10 * 60_000;

/** How long a no is: long enough for a burst of questions, short enough that installing or logging in is noticed. */
const NOT_READY_FOR_MS = 5_000;

/** How long a list waits for a provider that is still being asked. */
const LIST_WAIT_MS = 3_000;

interface Known {
  check: ProviderCheck;
  at: number;
}

/**
 * Whether a session can be started on each provider now. Asking one can mean
 * starting its agent, so an answer is kept for a while and asked for once at a
 * time, and a list does not wait for a slow one. One provider's trouble says
 * nothing of another: a driver without a `check` answers at once.
 */
export class ProviderAvailability {
  private readonly known = new Map<string, Known>();
  private readonly asking = new Map<string, Promise<ProviderCheck>>();

  constructor(
    private readonly registry: Pick<ProviderRegistry, 'list'>,
    private readonly opts: {
      now?: () => number;
      listWaitMs?: number;
      /** The context windows turns were measured to have, by the model's id: a provider's list can leave them out. */
      contextWindows?: () => Record<string, number>;
    } = {},
  ) {}

  /** Every provider; `refresh` asks again whatever is known. */
  async list({ refresh = false }: { refresh?: boolean } = {}): Promise<ApiProvider[]> {
    if (refresh) this.known.clear();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), this.opts.listWaitMs ?? LIST_WAIT_MS); });
    try {
      return await Promise.all(this.registry.list().map(async (driver) => {
        const off = driver.off?.() ?? null;
        if (off !== null) return this.described(driver, { status: 'off', message: off });
        const check = await Promise.race([this.checkOf(driver), late]);
        return this.described(driver, check ?? { status: 'checking' });
      }));
    } finally {
      clearTimeout(timer);
    }
  }

  /** One provider, waited for however long it takes; null for one there is no driver for. */
  async of(id: string): Promise<ApiProvider | null> {
    const driver = this.registry.list().find((d) => d.id === id);
    if (!driver) return null;
    const off = driver.off?.() ?? null;
    return this.described(driver, off !== null ? { status: 'off', message: off } : await this.checkOf(driver));
  }

  /**
   * The providers to offer without asking any: those that are not switched
   * off, and were not found wanting when they were last asked.
   */
  startable(): Pick<ProviderDriver, 'id' | 'name'>[] {
    return this.registry.list()
      .filter((driver) => (driver.off?.() ?? null) === null && (this.known.get(driver.id)?.check.status ?? 'ready') === 'ready')
      .map(({ id, name }) => ({ id, name }));
  }

  /** A setting changed what the answers were about. */
  forget(): void {
    this.known.clear();
    this.asking.clear();
  }

  private described(
    { id, name, capabilities, modes, lowestVersion }: ProviderDriver,
    check: ProviderCheck | { status: 'off'; message: string } | { status: 'checking' },
  ): ApiProvider {
    const measured = this.opts.contextWindows?.() ?? {};
    return {
      id, name, status: check.status,
      message: 'message' in check ? check.message : null,
      program: ('program' in check ? check.program : null) ?? null,
      lowestVersion: lowestVersion ?? null,
      models: 'models' in check
        ? check.models?.map((model) => ({ ...model, contextWindow: model.contextWindow ?? learnedContextWindow(model.id, measured) })) ?? null
        : null,
      capabilities, modes: { list: modes.list, default: modes.default, mostCareful: modes.mostCareful },
    };
  }

  private checkOf(driver: ProviderDriver): Promise<ProviderCheck> | ProviderCheck {
    if (!driver.check) return READY;
    const now = this.opts.now ?? Date.now;
    const known = this.known.get(driver.id);
    if (known && now() - known.at < (known.check.status === 'ready' ? READY_FOR_MS : NOT_READY_FOR_MS)) return known.check;
    const under = this.asking.get(driver.id);
    if (under) return under;
    const asked = driver.check().then((check) => {
      // Not when it was forgotten meanwhile: this answer is about what was set before.
      if (this.asking.get(driver.id) === asked) {
        this.asking.delete(driver.id);
        this.known.set(driver.id, { check, at: now() });
      }
      return check;
    });
    this.asking.set(driver.id, asked);
    return asked;
  }
}

/** A provider that is never asked. Its models are not told here either. */
const READY: ProviderCheck = { status: 'ready', models: null };
