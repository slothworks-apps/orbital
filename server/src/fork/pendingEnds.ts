/**
 * Sessions that handed themselves off and end once their current turn ends
 * (spec 2026-11-29-fork-and-handoff-design § Handoff): ending one mid-call
 * would cut off the very tool call that asked for it.
 */
export class PendingEnds {
  private readonly ids = new Set<string>();
  onDue: ((sessionId: string) => void) | null = null;

  mark(sessionId: string): void {
    this.ids.add(sessionId);
  }

  /** Called at every turn's end; ends a marked session. */
  turnEnded(sessionId: string): void {
    if (!this.ids.delete(sessionId)) return;
    this.onDue?.(sessionId);
  }
}
