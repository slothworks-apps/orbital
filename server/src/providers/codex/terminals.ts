import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OUTPUT_TAIL_BYTES } from '../../files/taskOutput.js';
import type { LaunchingCall } from '../../transcript/backgroundTasks.js';
import type { TaskEvent } from '../../transcript/subagents.js';
import { COMMAND_TOOL, commandAsWritten } from './items.js';
import type { OpenCommand } from './loop.js';

/**
 * Commands that outlive their turn, as background tasks. Codex never says
 * that a command has become one: it is asked for what still runs when a turn
 * ends. Nothing waits for them, not even Codex, which starts no turn when one
 * is over, so they are kept shells: the session asks for the user, and is not
 * put to sleep, which would end them (spec 2026-12-29-codex-control-design).
 */

/** `ShellIntent`'s word for a shell nothing waits for, as an agent says it. */
const KEPT = '[keep]';

interface Task {
  threadId: string;
  command: string;
  processId: string;
  /** Null when no file could be written: the task then has no output to open. */
  path: string | null;
  written: string;
  stopping: boolean;
}

export class Terminals {
  /** What each command wrote so far: only once it outlives its turn is it known to be needed. */
  private readonly outputs = new Map<string, string>();
  private readonly tasks = new Map<string, Task>();
  private dir: string | null = null;

  constructor(private readonly sessionId: string, private readonly emit: (event: TaskEvent) => void) {}

  has(itemId: string): boolean {
    return this.tasks.has(itemId);
  }

  began(itemId: string): void {
    this.outputs.set(itemId, '');
  }

  wrote(itemId: string, delta: string): void {
    const task = this.tasks.get(itemId);
    if (task) {
      this.append(task, delta);
      return;
    }
    const output = this.outputs.get(itemId);
    // As much as the output view ever shows.
    if (output !== undefined) this.outputs.set(itemId, (output + delta).slice(-OUTPUT_TAIL_BYTES));
  }

  /** The turn is over, and this command is not. */
  outlives(threadId: string, item: OpenCommand, processId: string): void {
    if (this.tasks.has(item.id)) return;
    const task: Task = { threadId, command: commandAsWritten(item.command), processId, path: null, written: '', stopping: false };
    try {
      // Readable by the user alone, like everything their commands say.
      this.dir ??= mkdtempSync(join(tmpdir(), 'orbital-codex-'));
      task.path = join(this.dir, `${this.tasks.size + 1}.output`);
      writeFileSync(task.path, '', { mode: 0o600 });
    } catch (error) {
      console.warn('orbital: no file for the output of a command:', error);
      task.path = null;
    }
    this.append(task, this.outputs.get(item.id) ?? '');
    this.outputs.delete(item.id);
    this.tasks.set(item.id, task);
    this.emit({
      type: 'system', subtype: 'task_started', session_id: this.sessionId, task_id: item.id, tool_use_id: item.id,
      task_type: 'local_bash', is_backgrounded: true, description: `${KEPT} ${task.command}`,
    });
  }

  /** A command is over, in its turn or after it. */
  ended(item: OpenCommand): void {
    this.outputs.delete(item.id);
    const task = this.tasks.get(item.id);
    if (!task) return;
    // Codex leaves out of its stream what a command wrote before it was
    // followed, and has all of it at the end.
    const whole = item.output ?? '';
    if (whole.length > task.written.length && whole.endsWith(task.written)) this.rewrite(task, whole);
    if (!task.stopping && item.exitCode !== null) {
      this.append(task, `${task.written === '' || task.written.endsWith('\n') ? '' : '\n'}[exited with code ${item.exitCode}]\n`);
    }
    this.emit({
      type: 'system', subtype: 'task_notification', session_id: this.sessionId, task_id: item.id, tool_use_id: item.id, summary: '',
      status: task.stopping ? 'stopped' : item.exitCode === 0 ? 'completed' : 'failed',
    });
    // The launching call is still asked for, and the text is in the file.
    task.written = '';
  }

  /** What to ask Codex with to stop a task; null for one it does not have. */
  toStop(taskId: string): { threadId: string; processId: string } | null {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    task.stopping = true;
    return { threadId: task.threadId, processId: task.processId };
  }

  /** Codex did not stop it after all. */
  notStopped(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (task) task.stopping = false;
  }

  launchingCall(itemId: string): LaunchingCall | undefined {
    const task = this.tasks.get(itemId);
    return task && { name: COMMAND_TOOL, input: { command: task.command }, ...(task.path !== null ? { outputPath: task.path } : {}) };
  }

  private append(task: Task, text: string): void {
    task.written = (task.written + text).slice(-OUTPUT_TAIL_BYTES);
    this.toFile(task, () => { if (text !== '') appendFileSync(task.path!, text); });
  }

  private rewrite(task: Task, text: string): void {
    task.written = text.slice(-OUTPUT_TAIL_BYTES);
    this.toFile(task, () => writeFileSync(task.path!, text));
  }

  private toFile(task: Task, write: () => void): void {
    if (task.path === null) return;
    try {
      write();
    } catch (error) {
      console.warn('orbital: the output of a command could not be written:', error);
    }
  }
}
