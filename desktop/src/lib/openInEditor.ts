import { parseRevealPath } from './showInFolder';

/**
 * The editors the where-row's menu can open a session's folder in, whether or
 * not the IDE bridge has one connected (spec
 * 2026-12-10-where-row-popup-and-menu-design § Open in an editor). Each is
 * found by the URL scheme it registers with macOS and opened by its bundle id,
 * so a folder lands in the app the scheme check found.
 */
export interface KnownEditor {
  id: string;
  /** What the menu row says after "Open in". */
  name: string;
  /** The URL scheme whose registered app is this editor. */
  protocol: string;
  bundleId: string;
}

export const KNOWN_EDITORS: readonly KnownEditor[] = [
  { id: 'vscode', name: 'VS Code', protocol: 'vscode://', bundleId: 'com.microsoft.VSCode' },
];

/**
 * The editors installed here, as the page gets them. `appFor` is Electron's
 * `app.getApplicationNameForProtocol`, which answers an empty string when no
 * app handles the scheme.
 */
export function installedEditors(appFor: (protocol: string) => string): { id: string; name: string }[] {
  return KNOWN_EDITORS.filter((editor) => appFor(editor.protocol) !== '').map(({ id, name }) => ({ id, name }));
}

/**
 * What a page asked to open, or null for anything else. It comes from a page,
 * so the editor must be one of `KNOWN_EDITORS` and the folder an absolute
 * path: it ends up as an argument to `open`, which would resolve a relative
 * one against wherever main runs, and would take one starting with `-` as an
 * option.
 */
export function parseOpenInEditor(payload: unknown): { bundleId: string; path: string } | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { editor, path } = payload as { editor?: unknown; path?: unknown };
  const known = KNOWN_EDITORS.find((candidate) => candidate.id === editor);
  // The same rule Show in Finder applies to a path from a page.
  const folder = parseRevealPath(path);
  if (!known || folder === null) return null;
  return { bundleId: known.bundleId, path: folder };
}
