import { EventEmitter } from 'node:events';

/**
 * The server this app owns, forked or adopted (spec
 * 2026-10-20-update-restart-keeps-sessions-design § 1): what `main.ts` needs
 * of it — its pid, a way to stop it, and its death. A `ChildProcess` is one.
 */
export interface ServerProcess {
  readonly pid?: number | undefined;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', listener: (code: number | null) => void): this;
  once(event: 'exit', listener: (code: number | null) => void): this;
}

/** How often an adopted server is checked for: it is not our child, so no `exit` comes on its own. */
export const ADOPTED_POLL_MS = 2_000;

/**
 * A server this app took over from the copy that quit for the update. Not
 * our child, so its death is read by polling its pid; it emits `exit` with
 * no code, once.
 */
export class AdoptedServer extends EventEmitter implements ServerProcess {
  private timer: ReturnType<typeof setInterval> | null;

  constructor(
    readonly pid: number,
    private readonly alive: (pid: number) => boolean,
    pollMs = ADOPTED_POLL_MS,
  ) {
    super();
    this.timer = setInterval(() => {
      if (this.alive(this.pid)) return;
      this.stopPolling();
      this.emit('exit', null);
    }, pollMs);
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    try {
      process.kill(this.pid, signal);
      return true;
    } catch {
      return false;
    }
  }

  private stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
