import { describe, expect, it } from 'vitest';
import {
  hostBehaviour,
  orphanStopCommand,
  serverBaseUrl,
  serverHostFor,
  serverLaunch,
  tokenCommand,
  type LaunchContext,
} from '../src/lib/serverHost';
import { platformTraits } from '../src/lib/platform';

const ctx: LaunchContext = {
  env: { PATH: '/usr/bin', ORBITAL_PORT: '4800', ORBITAL_HEADLESS: '1', ORBITAL_DATA_DIR: '/data' },
  appVersion: '0.54.0',
  parentPid: 1234,
  bundled: { entry: '/App/Resources/server/index.mjs', staticDir: '/App/Resources/web', migrationsDir: '/App/Resources/drizzle' },
  wslDistro: 'Ubuntu',
};

describe('serverHostFor', () => {
  it('gives each platform its host, and agrees with the traits', () => {
    expect(serverHostFor('darwin')).toBe('bundled');
    expect(serverHostFor('linux')).toBe('package');
    expect(serverHostFor('win32')).toBe('wsl');
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(platformTraits(platform).serverHost).toBe(serverHostFor(platform));
    }
  });
});

describe('serverBaseUrl', () => {
  it('is 127.0.0.1 for a local server, localhost through WSL’s forwarding', () => {
    expect(serverBaseUrl('bundled', 4737)).toBe('http://127.0.0.1:4737');
    expect(serverBaseUrl('package', 4737)).toBe('http://127.0.0.1:4737');
    expect(serverBaseUrl('wsl', 4800)).toBe('http://localhost:4800');
  });
});

describe('serverLaunch', () => {
  it('forks the bundled server on the Mac with the environment it always had', () => {
    const launch = serverLaunch('bundled', ctx);
    expect(launch).toEqual({
      kind: 'fork',
      entry: '/App/Resources/server/index.mjs',
      env: {
        ...ctx.env,
        ORBITAL_RESOLVE_PATH: '1',
        ORBITAL_STATIC_DIR: '/App/Resources/web',
        ORBITAL_MIGRATIONS_DIR: '/App/Resources/drizzle',
        ORBITAL_VERSION: '0.54.0',
        ORBITAL_PARENT_PID: '1234',
      },
    });
  });

  it('spawns the package’s node on Linux, as a desktop member, never headless', () => {
    const launch = serverLaunch('package', ctx);
    if (launch.kind !== 'spawn') throw new Error('expected a spawn');
    expect(launch.command).toBe('/usr/lib/orbital/node');
    expect(launch.args).toEqual(['/usr/lib/orbital/server/index.mjs']);
    expect(launch.requires).toEqual(['/usr/lib/orbital/node', '/usr/lib/orbital/server/index.mjs']);
    expect(launch.env).toMatchObject({
      ORBITAL_STATIC_DIR: '/usr/lib/orbital/web',
      ORBITAL_MIGRATIONS_DIR: '/usr/lib/orbital/server/drizzle',
      ORBITAL_RESOLVE_PATH: '1',
      ORBITAL_VERSION: '0.54.0',
      ORBITAL_PARENT_PID: '1234',
      ORBITAL_PORT: '4800',
      ORBITAL_DATA_DIR: '/data',
    });
    expect(launch.env).not.toHaveProperty('ORBITAL_HEADLESS');
    expect(launch.env).not.toHaveProperty('ORBITAL_HOST_OS');
  });

  it('spawns wsl.exe on Windows, the server’s environment set inside WSL', () => {
    const launch = serverLaunch('wsl', ctx);
    if (launch.kind !== 'spawn') throw new Error('expected a spawn');
    expect(launch.command).toBe('wsl.exe');
    expect(launch.requires).toEqual([]);
    const script = launch.args[launch.args.length - 1];
    expect(launch.args.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--exec', 'sh', '-c']);
    expect(script).toContain(`ORBITAL_HOST_OS='windows'`);
    expect(script).toContain(`ORBITAL_PORT='4800'`);
    expect(script).toContain(`ORBITAL_VERSION='0.54.0'`);
    // A Windows path or pid means nothing inside WSL.
    expect(script).not.toContain('ORBITAL_DATA_DIR');
    expect(script).not.toContain('1234');
    expect(script).not.toContain('ORBITAL_HEADLESS');
  });

  it('cannot start in WSL before a distribution is known', () => {
    expect(() => serverLaunch('wsl', { ...ctx, wslDistro: undefined })).toThrow();
  });
});

describe('hostBehaviour', () => {
  it('talks to a server over postMessage only where it is a utility process', () => {
    expect(hostBehaviour('bundled').messages).toBe(true);
    expect(hostBehaviour('package').messages).toBe(false);
    expect(hostBehaviour('wsl').messages).toBe(false);
  });

  it('under WSL: no pid check, no native dialogs that return Windows paths', () => {
    expect(hostBehaviour('wsl')).toMatchObject({
      ownerAlive: 'never',
      token: 'wsl',
      orphan: 'wsl',
      cliPrompt: false,
      chooseDirectory: false,
      paths: 'wsl',
    });
  });
});

describe('tokenCommand and orphanStopCommand', () => {
  it('go through wsl.exe only under WSL', () => {
    expect(tokenCommand('bundled', null)).toBeNull();
    expect(tokenCommand('package', null)).toBeNull();
    expect(tokenCommand('wsl', 'Ubuntu')?.slice(0, 3)).toEqual(['-d', 'Ubuntu', '--exec']);
    expect(orphanStopCommand('package', null, 99, 'TERM')).toBeNull();
    expect(orphanStopCommand('wsl', 'Ubuntu', 99, 'KILL')).toEqual(['-d', 'Ubuntu', '--exec', 'kill', '-KILL', '99']);
  });
});
