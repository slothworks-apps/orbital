/**
 * Why an agent in a sandbox asks: what it wants to do lies outside it (spec
 * 2026-12-29-codex-control-design § Approvals). Facts for the permission
 * card, which finds the words.
 */
export interface Crossing {
  /**
   * `network`: it needs the network. `outsideFolder`: it changes files
   * outside the session's folder. `other`: anything else the sandbox stops,
   * and all that is known when the agent only says that it wants out.
   */
  kind: 'network' | 'outsideFolder' | 'other';
  /** The session's folder. */
  folder: string;
  /** The host it wants to reach, where the agent named one. */
  host?: string;
  /** The files it changes, all of them, whichever are outside. */
  files?: CrossingFile[];
  /** The agent's own reason, as it wrote it; null when it gave none. */
  reason: string | null;
}

export interface CrossingFile {
  path: string;
  outside: boolean;
  /** Lines; null where the change is not known line by line. */
  added: number | null;
  removed: number | null;
}
