import { describe, expect, it } from 'vitest';
import {
  CHECKED_AT_KEY, CHECK_FAILED_KEY, COMMAND_KEY, ClaudeCodeUpdateService, INSTALL_KEY, NEWER_KEY, VERSION_KEY,
  type BinaryStamp, type ClaudeCodeUpdateDeps,
} from '../src/claudeCodeUpdate/service.js';

const BREW_LATEST = '/opt/homebrew/Caskroom/claude-code@latest/2.1.332/claude';

function harness(over: Partial<ClaudeCodeUpdateDeps> & { stored?: Record<string, string> } = {}) {
  const store = new Map<string, string>(Object.entries(over.stored ?? { [VERSION_KEY]: '2.1.332' }));
  const published: Record<string, string>[] = [];
  const world = {
    version: '2.1.332' as string | null,
    stamp: { realPath: BREW_LATEST, mtimeMs: 1 } as BinaryStamp | null,
    tags: { latest: '2.1.358', stable: '2.1.352' } as unknown,
    registryDown: false,
    settingsJson: null as string | null,
    versionReads: 0,
    installedChanged: 0,
  };
  const service = new ClaudeCodeUpdateService({
    cliPath: '/opt/homebrew/bin/claude',
    settings: { get: (k) => store.get(k) ?? '', set: (k, v) => void store.set(k, v) },
    publish: (changed) => void published.push(changed),
    readVersion: () => {
      world.versionReads++;
      return Promise.resolve(world.version);
    },
    claudeDir: () => '/home/a/.claude',
    onInstalledChanged: () => void world.installedChanged++,
    fetchDistTags: () => (world.registryDown ? Promise.reject(new Error('offline')) : Promise.resolve(world.tags)),
    stampOf: () => Promise.resolve(world.stamp),
    readSettingsJson: () => Promise.resolve(world.settingsJson),
    now: () => 1000,
    ...over,
  });
  // An unset key reads as empty, as the server's own store reads it.
  const read = { get: (k: string) => store.get(k) ?? '' };
  return { service, store: read, published, world };
}

describe('ClaudeCodeUpdateService', () => {
  it('finds the newer release of the channel the install follows', async () => {
    const { service, store } = harness();
    await service.watch();
    await service.check();
    expect(store.get(NEWER_KEY)).toBe('2.1.358');
    expect(store.get(COMMAND_KEY)).toBe('brew upgrade --cask claude-code@latest');
    expect(store.get(INSTALL_KEY)).toBe('brew');
    expect(store.get(CHECKED_AT_KEY)).toBe('1000');
    expect(store.get(CHECK_FAILED_KEY)).toBe('');
  });

  it('does not offer a stable install a release only the latest channel has', async () => {
    const { service, store, world } = harness({ stored: { [VERSION_KEY]: '2.1.352' } });
    world.version = '2.1.352';
    world.stamp = { realPath: '/opt/homebrew/Caskroom/claude-code/2.1.352/claude', mtimeMs: 1 };
    await service.watch();
    await service.check();
    expect(store.get(NEWER_KEY)).toBe('');
    expect(store.get(COMMAND_KEY)).toBe('brew upgrade --cask claude-code');
  });

  it('reads the native installer’s channel from the Claude settings', async () => {
    const { service, store, world } = harness();
    world.stamp = { realPath: '/home/a/.local/share/claude/versions/2.1.332', mtimeMs: 1 };
    world.settingsJson = '{"autoUpdatesChannel":"stable"}';
    await service.watch();
    await service.check();
    expect(store.get(NEWER_KEY)).toBe('2.1.352');
    expect(store.get(COMMAND_KEY)).toBe('claude update');
  });

  it('keeps what it knew when the registry does not answer', async () => {
    const { service, store, world } = harness();
    await service.watch();
    await service.check();
    world.registryDown = true;
    await service.check();
    expect(store.get(NEWER_KEY)).toBe('2.1.358');
    expect(store.get(CHECKED_AT_KEY)).toBe('1000');
    expect(store.get(CHECK_FAILED_KEY)).toBe('true');
  });

  it('keeps an earlier run’s newer release while the registry is down, until the install catches up', async () => {
    const { service, store, world } = harness({
      stored: { [VERSION_KEY]: '2.1.332', [NEWER_KEY]: '2.1.358', [CHECKED_AT_KEY]: '500' },
    });
    world.registryDown = true;
    await service.watch();
    await service.check();
    expect(store.get(NEWER_KEY)).toBe('2.1.358');
    world.version = '2.1.358';
    world.stamp = { realPath: BREW_LATEST.replace('2.1.332', '2.1.358'), mtimeMs: 2 };
    await service.watch();
    expect(store.get(NEWER_KEY)).toBe('');
  });

  it('sees an update made behind its back, without asking the registry again', async () => {
    const { service, store, published, world } = harness();
    await service.watch();
    await service.check();
    const reads = world.versionReads;

    // Nothing moved on disk: the binary is not run.
    await service.watch();
    expect(world.versionReads).toBe(reads);

    world.version = '2.1.358';
    world.stamp = { realPath: BREW_LATEST.replace('2.1.332', '2.1.358'), mtimeMs: 2 };
    published.length = 0;
    await service.watch();
    expect(store.get(VERSION_KEY)).toBe('2.1.358');
    expect(store.get(NEWER_KEY)).toBe('');
    expect(published).toEqual([{ [VERSION_KEY]: '2.1.358', [NEWER_KEY]: '' }]);
    expect(world.installedChanged).toBe(1);
  });

  it('looks again when the binary does not run mid-update', async () => {
    const { service, store, world } = harness();
    await service.watch();
    world.stamp = { realPath: BREW_LATEST.replace('2.1.332', '2.1.358'), mtimeMs: 2 };
    world.version = null;
    await service.watch();
    expect(store.get(VERSION_KEY)).toBe('2.1.332');
    world.version = '2.1.358';
    await service.watch();
    expect(store.get(VERSION_KEY)).toBe('2.1.358');
  });

  it('says there is no command when it cannot tell how it was installed', async () => {
    const { service, store, world } = harness();
    world.stamp = { realPath: '/usr/local/bin/claude', mtimeMs: 1 };
    await service.watch();
    await service.check();
    expect(store.get(INSTALL_KEY)).toBe('unknown');
    expect(store.get(COMMAND_KEY)).toBe('');
    expect(store.get(NEWER_KEY)).toBe('2.1.358');
  });

  it('publishes nothing when a check changes nothing', async () => {
    const { service, published } = harness();
    await service.watch();
    await service.check();
    published.length = 0;
    await service.check();
    expect(published).toEqual([]);
  });
});
