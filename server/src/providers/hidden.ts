import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { sessionOfRequest, sessionOfTopic } from '@orbital/shared/remote/segments';
import { refusalBody } from '../api/providerGuard.js';
import type { OrbitalDb } from '../db/database.js';
import { sessions } from '../db/schema.js';
import type { ProviderRegistry } from './registry.js';

/** What a frame of the `sessions` topic can say of a session that is hidden: that it is gone. */
const REMOVE = 'remove';

/**
 * The sessions of the providers that are switched off. They run on and keep
 * their rows; nothing shows them, tells of them or takes a word for them until
 * the switch is on again (adr
 * switching-a-provider-off-hides-its-sessions). Those another device of the
 * group runs are hidden here all the same.
 */
export class HiddenSessions {
  private off: ReadonlySet<string> = new Set();
  /** A session's provider never changes, and every frame published asks for it. */
  private readonly known = new Map<string, string>();

  constructor(
    private readonly db: OrbitalDb,
    private readonly registry: Pick<ProviderRegistry, 'list' | 'refusal'>,
    /** The provider of a session another device runs, or null for one no device is known to. */
    private readonly elsewhere: (sessionId: string) => string | null = () => null,
  ) {
    this.refresh();
  }

  /** Reads the switches again. Returns the providers hidden by it, and the ones back. */
  refresh(): { hidden: string[]; shown: string[] } {
    const before = this.off;
    this.off = new Set(this.registry.list().filter((driver) => (driver.off?.() ?? null) !== null).map(({ id }) => id));
    return { hidden: [...this.off].filter((id) => !before.has(id)), shown: [...before].filter((id) => !this.off.has(id)) };
  }

  /** The providers whose sessions are hidden. */
  providers(): string[] {
    return [...this.off];
  }

  hides(provider: unknown): boolean {
    return typeof provider === 'string' && this.off.has(provider);
  }

  has(sessionId: string): boolean {
    return this.off.size > 0 && this.hides(this.providerOf(sessionId));
  }

  /** Whether a frame is about a hidden session, and so for nobody. */
  withholds(topic: string, payload: Record<string, unknown>): boolean {
    if (this.off.size === 0) return false;
    const about = sessionOfTopic(topic);
    if (about !== null) return this.has(about);
    if (topic === 'errors') return this.isOfHidden(payload.error);
    if (topic !== 'sessions' || payload.event === REMOVE) return false;
    return this.hides((payload.session as { provider?: unknown } | undefined)?.provider) || this.isOfHidden(payload);
  }

  /**
   * Answers a request about a hidden session: there is none to read, and
   * nothing is done to it. Registered before the federation's hook, which
   * would hand on what is asked of another device's.
   */
  guard(app: FastifyInstance): void {
    app.addHook('preHandler', async (req, reply) => {
      if (this.off.size === 0) return;
      const id = sessionOfRequest(req.url);
      if (id === null || !this.has(id)) return;
      if (req.method === 'GET' || req.method === 'HEAD') return reply.code(404).send({ error: 'not_found' });
      const refusal = this.registry.refusal(this.providerOf(id)!, 'This');
      return reply.code(422).send(refusal ? refusalBody(refusal) : { error: 'not_found' });
    });
  }

  private isOfHidden(about: unknown): boolean {
    const id = (about as { sessionId?: unknown } | null | undefined)?.sessionId;
    return typeof id === 'string' && this.has(id);
  }

  private providerOf(sessionId: string): string | null {
    const known = this.known.get(sessionId);
    if (known !== undefined) return known;
    const provider = this.db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, sessionId)).get()?.provider;
    if (provider === undefined) return this.elsewhere(sessionId);
    this.known.set(sessionId, provider);
    return provider;
  }
}
