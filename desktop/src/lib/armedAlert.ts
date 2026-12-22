/**
 * The desktop's half of the armed alert (spec 2026-12-21-armed-alert-design
 * § 6, § 8; ADR an-armed-alert-may-be-loud): the server has already decided
 * that a moment came and consumed it, so the shell only plays the sound and
 * shows one notification — once per ring, in the main process, however many
 * windows are open.
 *
 * Nothing here may import electron or a Node built-in: `main.ts` reads the
 * frames, the focused window and the sounds folder, and asks these.
 */
import { ALERT_EVENT, ARMED_ALERT_SOUND_KEY, type FiredAlert } from '@orbital/shared/alerts';

/**
 * A `sessions` frame carrying a ring, read down to what the shell uses;
 * null for any other frame or a malformed one. A ring with no id, no
 * session or no title is not shown: a notification nobody can place is noise.
 */
export function parseAlertFrame(frame: unknown): Pick<FiredAlert, 'id' | 'sessionId' | 'title' | 'body'> | null {
  if (typeof frame !== 'object' || frame === null) return null;
  const f = frame as Record<string, unknown>;
  if (f.topic !== 'sessions' || f.event !== ALERT_EVENT) return null;
  const alert = f.alert;
  if (typeof alert !== 'object' || alert === null) return null;
  const a = alert as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const id = str(a.id);
  const sessionId = str(a.sessionId) || str(f.sessionId);
  const title = str(a.title);
  if (!id || !sessionId || !title) return null;
  return { id, sessionId, title, body: str(a.body) };
}

/** How many ring ids are remembered against a repeat. */
export const RUNG_MEMORY = 64;

/**
 * The rings already played, by `FiredAlert.id`. The server publishes each
 * ring once, but a socket that drops and reconnects around it must not make
 * the Mac ring twice for one moment (spec § 3).
 */
export class RungAlerts {
  private readonly ids: string[] = [];

  /** True the first time an id is seen; false after. */
  first(id: string): boolean {
    if (this.ids.includes(id)) return false;
    this.ids.push(id);
    if (this.ids.length > RUNG_MEMORY) this.ids.shift();
    return true;
  }
}

/**
 * What the focused Orbital window shows: nothing (no Orbital window has
 * focus), the main window with the session its panel shows (null for none),
 * or a detached session window.
 */
export type FocusedView =
  | { kind: 'none' }
  | { kind: 'main'; openSessionId: string | null }
  | { kind: 'session-window'; sessionId: string };

/**
 * Whether the Mac rings for a ring of `sessionId` (spec § 6): always — in
 * front, in the background, whatever the ordinary notification settings say
 * — except when the armed session is the one open in the focused window. The
 * user is looking at it already.
 */
export function shouldRing(sessionId: string, focused: FocusedView): boolean {
  if (focused.kind === 'main') return focused.openSessionId !== sessionId;
  if (focused.kind === 'session-window') return focused.sessionId !== sessionId;
  return true;
}

/**
 * `open-session` as main reads it: the session the main window's panel
 * shows, or null for none. Anything but a non-empty string reads as none — a
 * malformed message may cost one quiet ring, never a missed one.
 */
export function parseOpenSession(payload: unknown): string | null {
  return typeof payload === 'string' && payload !== '' ? payload : null;
}

/**
 * The names of the system sounds a folder listing holds: each file with the
 * extension, without it, sorted. Hidden files are left out. A name that is
 * not in this list is never played (`alertSoundName`).
 */
export function soundNamesOf(files: readonly string[], ext: string): string[] {
  const names = new Set<string>();
  for (const file of files) {
    if (file.startsWith('.') || !file.endsWith(ext)) continue;
    const name = file.slice(0, -ext.length);
    if (isPlainSoundName(name)) names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * A name that can only ever be one file in the sounds folder: no separator,
 * no parent, nothing empty. The list is read from the folder, so this is a
 * second wall behind it, not the first.
 */
function isPlainSoundName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !/[\\/\0]/.test(name);
}

/**
 * The sound to play: the one asked for when the folder holds it, else the
 * platform's default when the folder holds that, else the first one there;
 * null when there is nothing to play. `asked` comes from a setting or from
 * the renderer and ends up in a process argument, so it is matched against
 * the listing, never used as given.
 */
export function alertSoundName(asked: unknown, available: readonly string[], fallback: string): string | null {
  if (typeof asked === 'string' && available.includes(asked)) return asked;
  if (available.includes(fallback)) return fallback;
  return available[0] ?? null;
}

/** The Mac's chosen sound out of `GET /api/settings`; empty is the default. */
export function parseAlertSoundSetting(body: unknown): string {
  if (typeof body !== 'object' || body === null) return '';
  const value = (body as Record<string, unknown>)[ARMED_ALERT_SOUND_KEY];
  return typeof value === 'string' ? value : '';
}
