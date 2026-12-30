type Socket = {
  send(data: string): void;
  on(ev: string, cb: (...args: any[]) => void): void;
  /** Set on a paired device's view of this hub (`ServingHalf`): not one of this device's own windows. */
  peer?: string;
};

export type HubOptions = {
  heartbeatIntervalMs?: number;
};

/**
 * How often every connected socket is sent a heartbeat frame. It has to be an
 * application-level frame rather than a WS protocol ping: browsers answer
 * protocol pings inside the implementation and page JavaScript never sees
 * them, so only a real frame can feed the client's watchdog
 * (spec: 2026-09-22-ws-reconnect-resync-design).
 */
export const WS_HEARTBEAT_INTERVAL_MS = 15_000;

export class Hub {
  private topics = new Map<string, Set<Socket>>();
  private readonly taps = new Set<(topic: string, payload: Record<string, unknown>) => void>();
  private readonly firstCbs: ((topic: string) => void)[] = [];
  private readonly lastCbs: ((topic: string) => void)[] = [];
  private readonly firstLocalCbs: ((topic: string) => void)[] = [];
  private readonly lastLocalCbs: ((topic: string) => void)[] = [];
  private heartbeatIntervalMs: number;
  /** Says which frames no socket gets (`HiddenSessions`). `onPublish` hears those too: the server's own books go on. */
  withholds: ((topic: string, payload: Record<string, unknown>) => boolean) | null = null;

  constructor(opts: HubOptions = {}) {
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? WS_HEARTBEAT_INTERVAL_MS;
  }

  /** Adds a listener; every one registered is called, in order. */
  onFirstSubscriber(cb: (topic: string) => void): void {
    this.firstCbs.push(cb);
  }

  onLastUnsubscriber(cb: (topic: string) => void): void {
    this.lastCbs.push(cb);
  }

  /**
   * Like `onFirstSubscriber`, counting only this device's own windows: a
   * paired device watching a topic (`Socket.peer`) is not one. What one
   * member asks of the others on behalf of its windows must not be asked
   * on behalf of a member that asked it, or two members would keep each
   * other watching for good.
   */
  onFirstLocalSubscriber(cb: (topic: string) => void): void {
    this.firstLocalCbs.push(cb);
  }

  onLastLocalSubscriber(cb: (topic: string) => void): void {
    this.lastLocalCbs.push(cb);
  }

  /** One listener throwing must not keep the topic from the others. */
  private notify(cbs: ((topic: string) => void)[], topic: string): void {
    for (const cb of cbs) {
      try {
        cb(topic);
      } catch (err) {
        console.warn(`[hub] a subscriber hook failed on ${topic}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  private subscribe(socket: Socket, topic: string): void {
    let set = this.topics.get(topic);
    if (!set) {
      set = new Set();
      this.topics.set(topic, set);
    }
    if (set.has(socket)) return;
    const wasEmpty = set.size === 0;
    const firstLocal = socket.peer === undefined && !hasLocal(set);
    set.add(socket);
    if (wasEmpty) this.notify(this.firstCbs, topic);
    if (firstLocal) this.notify(this.firstLocalCbs, topic);
  }

  private unsubscribe(socket: Socket, topic: string): void {
    const set = this.topics.get(topic);
    if (!set?.delete(socket)) return;
    const lastLocal = socket.peer === undefined && !hasLocal(set);
    if (set.size === 0) {
      this.topics.delete(topic);
      this.notify(this.lastCbs, topic);
    }
    if (lastLocal) this.notify(this.lastLocalCbs, topic);
  }

  handleSocket(socket: Socket): void {
    const mine = new Set<string>();
    socket.on('message', (raw: unknown) => {
      try {
        const msg = JSON.parse(String(raw));
        if (typeof msg.topic !== 'string') return;
        if (msg.type === 'subscribe') {
          mine.add(msg.topic);
          this.subscribe(socket, msg.topic);
        } else if (msg.type === 'unsubscribe') {
          mine.delete(msg.topic);
          this.unsubscribe(socket, msg.topic);
        }
      } catch {
        /* ignore malformed */
      }
    });
    // The frame carries no `topic`, so the client's router drops it and only
    // the watchdog sees it. `topics` is what the hub actually holds this
    // socket on, read from the topic sets rather than from `mine`: it is the
    // client's one way to tell "nothing was published" from "the server
    // stopped sending me this topic" (spec 2026-09-28-transcript-check-design).
    const heartbeat = setInterval(() => {
      try {
        const topics = [...mine].filter((topic) => this.topics.get(topic)?.has(socket));
        socket.send(JSON.stringify({ type: 'heartbeat', topics }));
      } catch {
        /* dead socket; close handler will clean up */
      }
    }, this.heartbeatIntervalMs);
    socket.on('close', () => {
      clearInterval(heartbeat);
      for (const topic of mine) this.unsubscribe(socket, topic);
    });
  }

  /**
   * Hears every frame published, whether a socket listens or not: for what
   * on the server folds the feed itself (the armed alerts' decider). A
   * listener throwing does not keep the frame from the sockets.
   */
  onPublish(listener: (topic: string, payload: Record<string, unknown>) => void): () => void {
    this.taps.add(listener);
    return () => this.taps.delete(listener);
  }

  publish(topic: string, payload: Record<string, unknown>): void {
    for (const tap of this.taps) {
      try {
        tap(topic, payload);
      } catch (err) {
        console.warn(`[hub] a publish listener failed on ${topic}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const set = this.topics.get(topic);
    if (!set || this.withholds?.(topic, payload)) return;
    const data = JSON.stringify({ topic, ...payload });
    for (const socket of set) {
      try {
        socket.send(data);
      } catch {
        /* dead socket; close handler will clean up */
      }
    }
  }

  subscriberCount(topic: string): number {
    return this.topics.get(topic)?.size ?? 0;
  }
}

function hasLocal(set: Set<Socket>): boolean {
  for (const socket of set) if (socket.peer === undefined) return true;
  return false;
}
