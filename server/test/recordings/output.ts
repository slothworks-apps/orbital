import { errorText, plain, type ShownOptions } from './recording.js';

/** One thing that came out of the Runner. */
export type Output =
  | { hub: string; payload: Record<string, any> }
  | { callback: string; args: any[] }
  | { start: ShownOptions }
  /** What Orbital answered a permission ask or a hook with, its wording included. */
  | { reply: string; result: unknown };

/**
 * Everything that came out, in one list: whether a status went out before or
 * after the message beside it is part of the behaviour, and a list per topic
 * would lose it.
 */
export class OutputLog {
  readonly entries: Output[] = [];
  private listeners = new Set<() => void>();

  push(entry: Output): void {
    this.entries.push(plain(entry));
    this.changed();
  }

  /** Something other than an output moved, such as a query that ended. */
  changed(): void {
    for (const listener of this.listeners) listener();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The last few outputs in short, for the message of a failure. */
  tail(): string {
    const last = this.entries.slice(-6).map((e) => `  ${JSON.stringify(e).slice(0, 160)}`);
    return last.length > 0 ? `The last things Orbital put out:\n${last.join('\n')}` : 'Orbital put out nothing.';
  }
}

/** Callback arguments as they are stored: an optional last one not given is left out, and an `Error` would otherwise be `{}`. */
export function shownArgs(args: unknown[]): unknown[] {
  return (args.at(-1) === undefined ? args.slice(0, -1) : args).map((a) => (a instanceof Error ? { error: errorText(a) } : a));
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

/** The form the cleaner gives every uuid of a recording. */
export function placeholderUuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}
export const isPlaceholderUuid = (uuid: string) => uuid.startsWith('00000000-0000-4000-8000-');

/**
 * The stored form of a log. Times need nothing here: the replay's clock runs
 * by the recording. Ids do, because Orbital mints random ones: a message's
 * uuid reads as the one it had in the recording (`recordedIds`), and an id
 * the SDK never saw is numbered in order of appearance.
 */
export function serialise(log: OutputLog, recordedIds: ReadonlyMap<string, string>): string {
  const numbered = new Map<string, string>();
  const text = JSON.stringify(log.entries, null, 2).replace(UUID, (uuid) => {
    if (isPlaceholderUuid(uuid)) return uuid;
    const recorded = recordedIds.get(uuid);
    if (recorded) return recorded;
    if (!numbered.has(uuid)) numbered.set(uuid, `<id ${numbered.size + 1}>`);
    return numbered.get(uuid)!;
  });
  return `${text}\n`;
}
