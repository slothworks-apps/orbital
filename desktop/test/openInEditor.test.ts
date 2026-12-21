import { describe, expect, it } from 'vitest';
import { installedEditors, parseOpenInEditor } from '../src/lib/openInEditor';

describe('installedEditors', () => {
  it('lists an editor only when macOS has an app for its scheme', () => {
    expect(installedEditors(() => '')).toEqual([]);
    expect(installedEditors((protocol) => (protocol === 'vscode://' ? 'Visual Studio Code' : ''))).toEqual([
      { id: 'vscode', name: 'VS Code' },
    ]);
  });
});

describe('parseOpenInEditor', () => {
  it('takes a known editor and an absolute folder', () => {
    expect(parseOpenInEditor({ editor: 'vscode', path: '/Users/me/repo/.claude/worktrees/tray' })).toEqual({
      bundleId: 'com.microsoft.VSCode',
      path: '/Users/me/repo/.claude/worktrees/tray',
    });
  });

  it('refuses an unknown editor, a relative or option-like path, and anything that is not the shape', () => {
    for (const payload of [
      { editor: 'Terminal', path: '/tmp' },
      { editor: '__proto__', path: '/tmp' },
      { editor: 'vscode', path: 'repo' },
      { editor: 'vscode', path: '-a' },
      { editor: 'vscode', path: '/tmp\0/x' },
      { editor: 'vscode', path: ['/tmp'] },
      { editor: 'vscode' },
      '/tmp',
      null,
      undefined,
    ]) {
      expect(parseOpenInEditor(payload)).toBeNull();
    }
  });
});
