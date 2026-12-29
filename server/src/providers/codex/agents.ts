import type { TaskEvent } from '../../transcript/subagents.js';
import { Loop, type LoopDeps } from './loop.js';
import { agentName, agentNameFromTask, failureRow } from './items.js';
import type { ThreadItem, Turn } from './protocol.js';

/**
 * The session's subagents. Each is a thread of its own in the same process,
 * known from the item its parent's turn has about it, and it works for as long
 * as a turn of its own runs, whatever the parent does.
 */

/** How much is kept of a thread before anything says whose it is. More would be a thread that is nobody's. */
const MAX_HELD = 500;

export interface Agent {
  threadId: string;
  /** As the model named it. */
  name: string;
  /** The thread that started it, and the call there. */
  parent: string;
  call: string;
  loop: Loop;
  turnId: string | null;
  /** Told to Orbital as running. */
  working: boolean;
}

const ENDS: Record<string, 'completed' | 'stopped'> = { completed: 'completed', interrupted: 'stopped' };

export class Agents {
  private readonly agents = new Map<string, Agent>();
  /** What came from threads nothing has named yet, by thread. */
  private readonly held = new Map<string, (() => void)[]>();

  constructor(
    private readonly sessionId: string,
    private readonly deps: LoopDeps & { emitTask(event: TaskEvent): void; registered(): void },
  ) {}

  get(threadId: string): Agent | undefined {
    return this.agents.get(threadId);
  }

  all(): Agent[] {
    return [...this.agents.values()];
  }

  /** Keeps `again` for when the thread is known. */
  hold(threadId: string, again: () => void): void {
    const held = this.held.get(threadId) ?? [];
    if (held.length < MAX_HELD) held.push(again);
    this.held.set(threadId, held);
  }

  /** What an item in the thread `parent` says of its subagents. */
  heardOf(parent: string, item: ThreadItem): void {
    if (item.type === 'subAgentActivity') {
      const agent = this.agents.get(item.agentThreadId);
      if (item.does === 'started' && !agent) this.register(parent, item.id, item.agentThreadId, agentName(item.agentPath));
      // Its turn's own end says more; this is for one that never had a turn.
      else if (agent && agent.turnId === null && item.does in ENDS) this.rests(agent, ENDS[item.does]);
    } else if (item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent') {
      for (const id of item.receivers) if (!this.agents.has(id)) this.register(parent, item.id, id, agentNameFromTask(item.prompt));
    }
  }

  turnStarted(agent: Agent, turnId: string): void {
    agent.turnId = turnId;
    this.works(agent);
  }

  turnEnded(agent: Agent, turn: Turn): void {
    const failed = failureRow(turn, this.deps.now());
    if (failed) agent.loop.message([failed]);
    // It can have been given another one before this end was dealt with.
    if (agent.turnId !== null && agent.turnId !== turn.id) return;
    agent.turnId = null;
    this.rests(agent, failed ? 'failed' : ENDS[turn.status] ?? 'completed');
  }

  /** The call of the main loop a subagent's work belongs to, however deep it is. */
  mainCallOf(threadId: string, main: string | null): string | null {
    let agent = this.agents.get(threadId);
    // Each parent was known before its child, so this ends.
    while (agent && agent.parent !== main) agent = this.agents.get(agent.parent);
    return agent?.call ?? null;
  }

  private register(parent: string, call: string, threadId: string, name: string): void {
    const agent: Agent = { threadId, name, parent, call, loop: new Loop(threadId, this.deps), turnId: null, working: false };
    this.agents.set(threadId, agent);
    // Before its first turn is heard of: the main turn may end in between.
    this.works(agent);
    const held = this.held.get(threadId) ?? [];
    this.held.delete(threadId);
    for (const again of held) again();
    this.deps.registered();
  }

  /** The same event again is the same subagent back at work. */
  private works(agent: Agent): void {
    if (agent.working) return;
    agent.working = true;
    this.deps.emitTask({
      type: 'system', subtype: 'task_started', session_id: this.sessionId, task_id: agent.threadId, tool_use_id: agent.call,
      task_type: 'local_agent', is_backgrounded: true, description: agent.name,
    });
  }

  private rests(agent: Agent, status: 'completed' | 'failed' | 'stopped'): void {
    if (!agent.working) return;
    agent.working = false;
    this.deps.emitTask({
      type: 'system', subtype: 'task_notification', session_id: this.sessionId, task_id: agent.threadId, tool_use_id: agent.call,
      status, summary: '',
    });
  }
}
