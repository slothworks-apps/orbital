import { describe, expect, it } from 'vitest';
import { classifyInstall, isNewerVersion, nativeChannelFrom, parseDistTags } from '../src/claudeCodeUpdate/install.js';

describe('classifyInstall', () => {
  it('reads the cask, and its channel, from a Homebrew path', () => {
    expect(classifyInstall('/opt/homebrew/Caskroom/claude-code@latest/2.1.332/claude')).toEqual({
      kind: 'brew', command: 'brew upgrade --cask claude-code@latest', channel: 'latest',
    });
    expect(classifyInstall('/usr/local/Caskroom/claude-code/2.1.352/claude')).toEqual({
      kind: 'brew', command: 'brew upgrade --cask claude-code', channel: 'stable',
    });
    // Linuxbrew, as inside WSL.
    expect(classifyInstall('/home/linuxbrew/.linuxbrew/Caskroom/claude-code/2.1.352/claude').kind).toBe('brew');
  });

  it('never copies a cask name it does not know into a command', () => {
    expect(classifyInstall('/opt/homebrew/Caskroom/claude-code; rm -rf ~/2.1.0/claude')).toEqual({
      kind: 'unknown', command: null, channel: 'latest',
    });
    expect(classifyInstall('/opt/homebrew/Caskroom/constructor/1.0/claude').command).toBeNull();
  });

  it('reads a global npm package, under any prefix', () => {
    for (const path of [
      '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js',
      '/Users/a/.nvm/versions/node/v22.1.0/lib/node_modules/@anthropic-ai/claude-code/bin/claude',
    ]) {
      expect(classifyInstall(path)).toEqual({
        kind: 'npm', command: 'npm install -g @anthropic-ai/claude-code@latest', channel: 'latest',
      });
    }
  });

  it('reads the native installer, on the channel its setting names', () => {
    const path = '/Users/a/.local/share/claude/versions/2.1.332';
    expect(classifyInstall(path)).toEqual({ kind: 'native', command: 'claude update', channel: 'latest' });
    expect(classifyInstall(path, 'stable').channel).toBe('stable');
  });

  it('does not guess for anything else', () => {
    expect(classifyInstall('/usr/local/bin/claude').kind).toBe('unknown');
    expect(classifyInstall('/Users/a/claude/versions/old/claude').kind).toBe('unknown');
  });
});

describe('nativeChannelFrom', () => {
  it('is latest unless the settings say stable', () => {
    expect(nativeChannelFrom('{"autoUpdatesChannel":"stable"}')).toBe('stable');
    expect(nativeChannelFrom('{"autoUpdatesChannel":"latest"}')).toBe('latest');
    expect(nativeChannelFrom('{"autoUpdatesChannel":7}')).toBe('latest');
    expect(nativeChannelFrom('{}')).toBe('latest');
    expect(nativeChannelFrom('not json')).toBe('latest');
    expect(nativeChannelFrom('null')).toBe('latest');
    expect(nativeChannelFrom(null)).toBe('latest');
  });
});

describe('isNewerVersion', () => {
  it('compares numerically, part by part', () => {
    expect(isNewerVersion('2.1.358', '2.1.332')).toBe(true);
    expect(isNewerVersion('2.1.100', '2.1.99')).toBe(true);
    expect(isNewerVersion('2.2.0', '2.1.999')).toBe(true);
    expect(isNewerVersion('2.1.332', '2.1.332')).toBe(false);
    expect(isNewerVersion('2.1.352', '2.1.358')).toBe(false);
  });

  it('offers nothing it cannot read', () => {
    expect(isNewerVersion('2.2.0-beta.1', '2.1.0')).toBe(false);
    expect(isNewerVersion('latest', '2.1.0')).toBe(false);
    expect(isNewerVersion('2.1.358', '')).toBe(false);
    expect(isNewerVersion('', '2.1.0')).toBe(false);
  });
});

describe('parseDistTags', () => {
  it('keeps the two channels, and only values that read as a release', () => {
    expect(parseDistTags({ latest: '2.1.358', stable: '2.1.352', next: '2.1.358' })).toEqual({
      latest: '2.1.358', stable: '2.1.352',
    });
    expect(parseDistTags({ latest: '<b>2.1.358</b>', stable: 7 })).toEqual({});
    expect(parseDistTags('2.1.358')).toEqual({});
    expect(parseDistTags(null)).toEqual({});
  });
});
