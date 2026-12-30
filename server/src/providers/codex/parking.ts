/** Something the user has to decide, in line until everything before it is decided. */
export interface Waiting {
  /** The thread that waits for it. */
  threadId: string | null;
  /** Codex's id of its request, for one it can take back. */
  requestId?: string | number;
  /** Aborted when nobody waits for the answer any more. */
  withdrawn: AbortController;
  /** Puts it to the user, and resolves once it is over, decided or not. */
  put(): Promise<void>;
  /** It is let go before the user saw it. */
  drop(): void;
}

/**
 * The one line everything that asks the user stands in: approvals, questions
 * and plans, of the main loop and of its subagents. Codex asks several at
 * once, and the Runner parks one: a second would push the first away.
 */
export class Parking {
  private readonly line: Waiting[] = [];
  private current: Waiting | null = null;

  /** `failed`: one could not be put to the user. */
  constructor(private readonly failed: (error: unknown) => void) {}

  add(waiting: Waiting): void {
    this.line.push(waiting);
    void this.next();
  }

  /** Codex took one back. */
  withdraw(requestId: string | number): void {
    const at = this.line.findIndex((waiting) => waiting.requestId === requestId);
    if (at >= 0) this.line.splice(at, 1)[0].withdrawn.abort();
    if (this.current?.requestId === requestId) this.current.withdrawn.abort();
  }

  /** Nothing a thread asked so far will be answered any more; without one, nothing at all. */
  drop(threadId?: string | null): void {
    const meant = (waiting: Waiting) => threadId === undefined || waiting.threadId === threadId;
    const dropped = this.line.filter(meant);
    this.line.splice(0, this.line.length, ...this.line.filter((waiting) => !meant(waiting)));
    for (const waiting of dropped) waiting.drop();
    if (this.current && meant(this.current)) this.current.withdrawn.abort();
  }

  private async next(): Promise<void> {
    if (this.current) return;
    const waiting = this.line.shift();
    if (!waiting) return;
    this.current = waiting;
    try {
      await waiting.put();
    } catch (error) {
      this.failed(error);
    } finally {
      this.current = null;
    }
    void this.next();
  }
}
