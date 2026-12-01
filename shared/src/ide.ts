/**
 * The connected editors as Settings → Editors reads them (spec
 * 2026-12-01-editor-setup-hint-design). The server publishes them and the
 * desktop web reads them; neither the phone nor the relay does.
 */

/** The hub topic the list of connected editors is republished on whenever it changes. */
export const IDE_TOPIC = 'ide';

/** One connected editor window: no token, no port. */
export interface IdeEditorWindow {
  ideName: string;
  /** Absolute, as the editor's lock file has them. */
  workspaceFolders: string[];
}

/** What `IDE_TOPIC` carries: what `GET /api/ide/editors` would answer now. */
export interface IdeEditorsEvent {
  type: 'ide_editors';
  editors: IdeEditorWindow[];
}
