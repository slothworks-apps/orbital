/**
 * The desktop app that owns this server (spec
 * 2026-10-20-update-restart-keeps-sessions-design § 1). The app that forked
 * it names itself in `ORBITAL_PARENT_PID`; while it lives the server lives.
 * Before an update restart that keeps the server, it hands the server over:
 * the server stops watching it and waits `HANDOVER_TIMEOUT_MS` for the app
 * that starts after the update to adopt it. Nobody adopting, or the owner
 * gone without a handover, is the orphan case: `onOrphaned` closes the server.
 */

/** How often the server checks that its owner is still there. */
export const OWNER_POLL_MS = 2_000;
/** How long a handed-over server waits for the updated app to adopt it. */
export const HANDOVER_TIMEOUT_MS = 120_000;

export type OwnerHealth = { pid: number; parentPid: number; buildId: string | null; handover: boolean };

export class DesktopOwner {
  private ownerPid: number;
  private handedOver = false;
  private poll: ReturnType<typeof setInterval> | null = null;
  private handoverTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    ownerPid: number,
    private readonly opts: {
      buildId: string | null;
      onOrphaned: () => void;
      /** Whether `pid` is still there; `process.kill(pid, 0)` in production. */
      alive?: (pid: number) => boolean;
      pollMs?: number;
      handoverTimeoutMs?: number;
    },
  ) {
    this.ownerPid = ownerPid;
  }

  get health(): OwnerHealth {
    return { pid: process.pid, parentPid: this.ownerPid, buildId: this.opts.buildId, handover: this.handedOver };
  }

  /** Starts watching the owner. */
  watch(): void {
    this.stopPoll();
    this.poll = setInterval(() => {
      if (this.handedOver || this.isAlive(this.ownerPid)) return;
      this.stop();
      this.opts.onOrphaned();
    }, this.opts.pollMs ?? OWNER_POLL_MS);
    this.poll.unref?.();
  }

  /** The owner is about to quit for an update that keeps this server. */
  handover(): void {
    if (this.handedOver) return;
    this.handedOver = true;
    this.handoverTimer = setTimeout(() => {
      this.stop();
      this.opts.onOrphaned();
    }, this.opts.handoverTimeoutMs ?? HANDOVER_TIMEOUT_MS);
    this.handoverTimer.unref?.();
  }

  /** The updated app takes the server over; false unless it was handed over. */
  adopt(pid: number): boolean {
    if (!this.handedOver || !Number.isInteger(pid) || pid <= 0) return false;
    if (this.handoverTimer) clearTimeout(this.handoverTimer);
    this.handoverTimer = null;
    this.handedOver = false;
    this.ownerPid = pid;
    this.watch();
    return true;
  }

  stop(): void {
    this.stopPoll();
    if (this.handoverTimer) clearTimeout(this.handoverTimer);
    this.handoverTimer = null;
  }

  private stopPoll(): void {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
  }

  private isAlive(pid: number): boolean {
    if (this.opts.alive) return this.opts.alive(pid);
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      // EPERM: something is there we may not signal. Only ESRCH says it is gone.
      return (err as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  }
}
