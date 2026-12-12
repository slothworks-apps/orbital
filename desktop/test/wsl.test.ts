import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  decideWslStart,
  decodeWslOutput,
  describeWslFailure,
  dpkgCheckArgv,
  installArgv,
  isDpkgLockError,
  isUsableDistro,
  ROOT_PATH,
  isDistroName,
  killArgv,
  lastLines,
  listArgv,
  parseDistroList,
  serverArgv,
  serverPackageStep,
  shQuote,
  statusArgv,
  tokenArgv,
  versionArgv,
  windowsToWsl,
  wslServerEnv,
  wslToWindows,
  type WslCall,
} from '../src/lib/wsl';

const utf16 = (text: string, bom = false) =>
  Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')]);

/** `sh` is there on the Mac and Linux runners; Windows runs the pure assertions only. */
const hasSh = process.platform !== 'win32';

describe('shQuote', () => {
  it('single-quotes a value, closing and escaping a quote inside it', () => {
    expect(shQuote('plain')).toBe(`'plain'`);
    expect(shQuote('')).toBe(`''`);
    expect(shQuote(`it's`)).toBe(`'it'\\''s'`);
  });

  it.skipIf(!hasSh)('gives sh back exactly the value, whatever it holds', () => {
    for (const value of [`it's`, 'a b  c', '$HOME', '`id`', '"double"', 'back\\slash', "''", 'new\nline', '*', '-n']) {
      const out = execFileSync('sh', ['-c', `printf %s ${shQuote(value)}`], { encoding: 'utf8' });
      expect(out).toBe(value);
    }
  });
});

describe('argv', () => {
  it('asks WSL itself, then runs programs in the distribution without the login shell', () => {
    expect(statusArgv()).toEqual(['--status']);
    expect(listArgv()).toEqual(['--list', '--verbose']);
    expect(versionArgv('Ubuntu-24.04')).toEqual(['-d', 'Ubuntu-24.04', '--exec', 'cat', '/usr/lib/orbital/VERSION']);
  });

  it('installs the carried package as root, sbin on PATH, its path one argument', () => {
    expect(ROOT_PATH.split(':')).toEqual(expect.arrayContaining(['/usr/sbin', '/sbin']));
    expect(installArgv('Ubuntu', '/mnt/c/Users/Jan Novák/orbital.deb')).toEqual([
      '-d',
      'Ubuntu',
      '-u',
      'root',
      '--exec',
      'env',
      `PATH=${ROOT_PATH}`,
      'dpkg',
      '-i',
      '/mnt/c/Users/Jan Novák/orbital.deb',
    ]);
    expect(() => installArgv('Ubuntu', 'C:\\orbital.deb')).toThrow();
  });

  it('stops an orphan by its pid inside WSL, and refuses anything that is not a pid', () => {
    expect(killArgv('Ubuntu', 4242, 'TERM')).toEqual(['-d', 'Ubuntu', '--exec', 'kill', '-TERM', '4242']);
    expect(killArgv('Ubuntu', 4242, 'KILL').slice(-2)).toEqual(['-KILL', '4242']);
    for (const pid of [0, -1, 1.5, Number.NaN]) expect(() => killArgv('Ubuntu', pid, 'TERM')).toThrow();
  });

  it('refuses a distribution name that could become another argument or path', () => {
    expect(isDistroName('Ubuntu-24.04')).toBe(true);
    expect(isDistroName('my_distro.2')).toBe(true);
    for (const name of ['', '-u', 'a b', 'a\\b', 'a/b', '..', `x'y`]) {
      expect(isDistroName(name)).toBe(false);
      expect(() => versionArgv(name)).toThrow();
    }
  });

  it('reads the token with no double quote for Windows quoting to mangle', () => {
    const argv = tokenArgv('Ubuntu');
    expect(argv.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--exec', 'sh', '-c']);
    expect(argv[5]).not.toContain('"');
  });

  it.skipIf(!hasSh)('reads the token from the same data dir as the server', () => {
    const script = tokenArgv('Ubuntu')[5].replace('exec cat --', 'printf %s');
    const run = (env: Record<string, string>) =>
      execFileSync('sh', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env } });
    expect(run({ HOME: '/home/jan' })).toBe('/home/jan/.local/share/orbital/api-token');
    expect(run({ HOME: '/home/jan', XDG_DATA_HOME: '/data' })).toBe('/data/orbital/api-token');
    // A relative XDG_DATA_HOME is ignored, as the XDG spec says.
    expect(run({ HOME: '/home/jan', XDG_DATA_HOME: 'rel' })).toBe('/home/jan/.local/share/orbital/api-token');
    expect(run({ HOME: '/home/jan', ORBITAL_DATA_DIR: '/srv/o b' })).toBe('/srv/o b/api-token');
  });
});

describe('serverArgv', () => {
  const env = wslServerEnv({ appVersion: '0.54.0' });

  it('passes the spec’s environment, the host OS included, and the port only when set', () => {
    expect(env).toEqual({
      ORBITAL_STATIC_DIR: '/usr/lib/orbital/web',
      ORBITAL_MIGRATIONS_DIR: '/usr/lib/orbital/server/drizzle',
      ORBITAL_RESOLVE_PATH: '1',
      ORBITAL_VERSION: '0.54.0',
      ORBITAL_HOST_OS: 'windows',
    });
    expect(wslServerEnv({ appVersion: '1', port: '4800' }).ORBITAL_PORT).toBe('4800');
  });

  it('starts the packaged node through sh, the parent being the WSL process of this call', () => {
    const argv = serverArgv('Ubuntu', env);
    expect(argv.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--exec', 'sh', '-c']);
    expect(argv[5]).toMatch(/^exec env ORBITAL_PARENT_PID=\$PPID /);
    expect(argv[5]).toMatch(/ '\/usr\/lib\/orbital\/node' '\/usr\/lib\/orbital\/server\/index\.mjs'$/);
    expect(argv[5]).not.toContain('"');
  });

  it('refuses a variable name that is not one', () => {
    expect(() => serverArgv('Ubuntu', { 'A;rm -rf': 'x' })).toThrow();
  });

  it.skipIf(!hasSh)('hands the server every value exactly, quotes and all', () => {
    const values = { ORBITAL_VERSION: `0.54.0 'beta' $HOME`, ORBITAL_STATIC_DIR: '/a b/c' };
    // The same script, with `env` printing what the server would get instead of running it.
    const script = serverArgv('Ubuntu', values)[5].replace(/ '\/usr\/lib\/orbital\/node' .*$/, '');
    const out = execFileSync('sh', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
    const got = Object.fromEntries(out.trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    expect(got.ORBITAL_VERSION).toBe(values.ORBITAL_VERSION);
    expect(got.ORBITAL_STATIC_DIR).toBe(values.ORBITAL_STATIC_DIR);
    expect(Number(got.ORBITAL_PARENT_PID)).toBeGreaterThan(0);
  });
});

describe('decodeWslOutput', () => {
  const list = '  NAME      STATE           VERSION\n* Ubuntu    Running         2\n';

  it('reads UTF-16LE with and without a BOM, and UTF-8', () => {
    expect(decodeWslOutput(utf16(list, true))).toBe(list);
    expect(decodeWslOutput(utf16(list))).toBe(list);
    expect(decodeWslOutput(Buffer.from(list, 'utf8'))).toBe(list);
    expect(decodeWslOutput(Buffer.from(`\ufeff${list}`, 'utf8'))).toBe(list);
  });

  it('drops carriage returns and stray NULs', () => {
    expect(decodeWslOutput(utf16('a\r\nb\r\n'))).toBe('a\nb\n');
    expect(decodeWslOutput(Buffer.from('0.54.0\n\0', 'utf8'))).toBe('0.54.0\n');
    expect(decodeWslOutput(Buffer.alloc(0))).toBe('');
  });
});

describe('parseDistroList', () => {
  it('reads the rows, the default and the version, skipping the header', () => {
    const text = decodeWslOutput(
      utf16(
        '  NAME                   STATE           VERSION\r\n' +
          '* Ubuntu-24.04           Running         2\r\n' +
          '  docker-desktop         Stopped         2\r\n' +
          '  Legacy                 Stopped         1\r\n',
        true,
      ),
    );
    expect(parseDistroList(text)).toEqual([
      { name: 'Ubuntu-24.04', state: 'Running', version: 2, isDefault: true },
      { name: 'docker-desktop', state: 'Stopped', version: 2, isDefault: false },
      { name: 'Legacy', state: 'Stopped', version: 1, isDefault: false },
    ]);
  });

  it('reads a localised header and a state of two words', () => {
    const text = '  NAME      STATUS            VERSION\n* Ubuntu    Wird ausgeführt   2\n';
    expect(parseDistroList(text)).toEqual([{ name: 'Ubuntu', state: 'Wird ausgeführt', version: 2, isDefault: true }]);
  });

  it('finds no rows in a message', () => {
    expect(parseDistroList('Windows Subsystem for Linux has no installed distributions.\n')).toEqual([]);
    expect(parseDistroList('')).toEqual([]);
  });
});

describe('decideWslStart', () => {
  const ok = (stdout: string, code = 0): WslCall => ({ spawn: 'ok', code, stdout });
  const rows = '  NAME STATE VERSION\n* Ubuntu Running 2\n  Old Stopped 1\n';

  it('is ready on the default distribution', () => {
    expect(decideWslStart({ status: ok(''), list: ok(rows) })).toEqual({ kind: 'ready', distro: 'Ubuntu' });
  });

  it('takes the first distribution when none is marked default', () => {
    expect(decideWslStart({ status: ok(''), list: ok('  Debian Stopped 2\n  Ubuntu Stopped 2\n') })).toEqual({
      kind: 'ready',
      distro: 'Debian',
    });
  });

  it('asks for WSL 2 when the default distribution is WSL 1', () => {
    expect(decideWslStart({ status: ok(''), list: ok('* Old Stopped 1\n  Ubuntu Stopped 2\n') })).toEqual({
      kind: 'wsl1',
      distro: 'Old',
    });
  });

  it('says WSL is missing when there is no wsl.exe, or it fails and lists nothing', () => {
    const missing: WslCall = { spawn: 'missing', code: null, stdout: '' };
    expect(decideWslStart({ status: missing, list: missing })).toEqual({ kind: 'wsl-missing' });
    expect(decideWslStart({ status: ok('not installed', 1), list: ok('not installed', 1) })).toEqual({ kind: 'wsl-missing' });
  });

  it('says there is no distribution when WSL works and lists none', () => {
    expect(decideWslStart({ status: ok('Default Version: 2'), list: ok('no installed distributions', -1) })).toEqual({
      kind: 'no-distro',
    });
  });

  it('never picks a distribution another tool installed for itself', () => {
    for (const name of ['docker-desktop', 'docker-desktop-data', 'rancher-desktop', 'rancher-desktop-data', 'podman-machine-default']) {
      expect(isUsableDistro(name)).toBe(false);
    }
    expect(isUsableDistro('Ubuntu-24.04')).toBe(true);
    // Docker Desktop made itself the default: the user's Ubuntu is used.
    expect(decideWslStart({ status: ok(''), list: ok('* docker-desktop Running 2\n  Ubuntu Stopped 2\n') })).toEqual({
      kind: 'ready',
      distro: 'Ubuntu',
    });
  });

  it('prefers a usable WSL 2 distribution over a WSL 1 one that is not the default', () => {
    expect(
      decideWslStart({ status: ok(''), list: ok('* docker-desktop Running 2\n  Old Stopped 1\n  Ubuntu Stopped 2\n') }),
    ).toEqual({ kind: 'ready', distro: 'Ubuntu' });
  });

  it('asks for Ubuntu when only tool distributions are installed', () => {
    expect(
      decideWslStart({ status: ok(''), list: ok('* docker-desktop Running 2\n  docker-desktop-data Stopped 2\n') }),
    ).toEqual({ kind: 'needs-ubuntu' });
  });

  it('trusts listed rows even when --status failed', () => {
    expect(decideWslStart({ status: ok('', 1), list: ok(rows) })).toEqual({ kind: 'ready', distro: 'Ubuntu' });
  });
});

describe('dpkg', () => {
  it('checks for dpkg itself before an install', () => {
    expect(dpkgCheckArgv('Ubuntu')).toEqual(['-d', 'Ubuntu', '--exec', 'env', `PATH=${ROOT_PATH}`, 'sh', '-c', 'command -v dpkg']);
  });

  it('tells a held lock from any other failure', () => {
    for (const text of [
      'E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 412 (apt)',
      'dpkg: error: dpkg frontend lock was locked by another process with pid 412',
      'dpkg: error: dpkg status database is locked by another process',
    ]) {
      expect(isDpkgLockError(text)).toBe(true);
    }
    expect(isDpkgLockError('dpkg: dependency problems prevent configuration of orbital')).toBe(false);
  });
});

describe('describeWslFailure', () => {
  const args = ['-d', 'Ubuntu', '--exec', 'cat', '/x'];

  it('tells a missing wsl.exe, a timeout, a failed start and an exit code apart', () => {
    expect(describeWslFailure(args, { spawn: 'missing', code: null, stdout: '' })).toContain('wsl.exe was not found');
    expect(describeWslFailure(args, { spawn: 'timeout', code: null, stdout: '' })).toContain('timed out');
    expect(describeWslFailure(args, { spawn: 'failed', code: null, stdout: '' })).toContain('could not be started');
    expect(describeWslFailure(args, { spawn: 'ok', code: 1, stdout: '', stderr: 'cat: /x: No such file\n' })).toBe(
      'wsl.exe -d Ubuntu --exec cat /x: it exited with code 1 — cat: /x: No such file',
    );
  });
});

describe('serverPackageStep', () => {
  it('installs when the version file is missing or names another version', () => {
    expect(serverPackageStep('0.54.0\n', '0.54.0')).toBe('ready');
    expect(serverPackageStep('0.53.1\n', '0.54.0')).toBe('install');
    expect(serverPackageStep(null, '0.54.0')).toBe('install');
    expect(serverPackageStep('', '0.54.0')).toBe('install');
  });
});

describe('lastLines', () => {
  it('keeps the last non-empty lines', () => {
    expect(lastLines('a\n\nb\nc  \n\n', 2)).toBe('b\nc');
  });
});

describe('wslToWindows', () => {
  it('turns /mnt/<drive> into the drive, upper-case', () => {
    expect(wslToWindows('/mnt/c/Users/jan/a.png', 'Ubuntu')).toBe('C:\\Users\\jan\\a.png');
    expect(wslToWindows('/mnt/d', 'Ubuntu')).toBe('D:\\');
    expect(wslToWindows('/mnt/C/x', 'Ubuntu')).toBe('C:\\x');
  });

  it('keeps spaces, and drops a trailing separator and dot segments', () => {
    expect(wslToWindows('/mnt/c/Program Files/My App/', 'Ubuntu')).toBe('C:\\Program Files\\My App');
    expect(wslToWindows('/mnt/c/a/./b/../c', 'Ubuntu')).toBe('C:\\a\\c');
  });

  it('puts every other path under \\\\wsl.localhost\\<distro>', () => {
    expect(wslToWindows('/home/jan/repo/shot.png', 'Ubuntu-24.04')).toBe('\\\\wsl.localhost\\Ubuntu-24.04\\home\\jan\\repo\\shot.png');
    expect(wslToWindows('/home/jan/my repo/', 'Ubuntu')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\jan\\my repo');
    expect(wslToWindows('/mnt/wsl/x', 'Ubuntu')).toBe('\\\\wsl.localhost\\Ubuntu\\mnt\\wsl\\x');
    expect(wslToWindows('/', 'Ubuntu')).toBe('\\\\wsl.localhost\\Ubuntu\\');
  });

  it('refuses what is not an absolute Linux path', () => {
    for (const p of ['relative/x', 'C:\\a', '', '/a\\b', '/a\0b']) expect(wslToWindows(p, 'Ubuntu')).toBeNull();
    expect(wslToWindows('/home/jan', 'bad name')).toBeNull();
  });
});

describe('windowsToWsl', () => {
  it('turns a drive path into /mnt/<drive>, lower-case', () => {
    expect(windowsToWsl('C:\\Users\\jan\\a.png', 'Ubuntu')).toBe('/mnt/c/Users/jan/a.png');
    expect(windowsToWsl('c:\\Users', 'Ubuntu')).toBe('/mnt/c/Users');
    expect(windowsToWsl('D:\\', 'Ubuntu')).toBe('/mnt/d');
    expect(windowsToWsl('C:/Users/jan', 'Ubuntu')).toBe('/mnt/c/Users/jan');
  });

  it('keeps spaces, and drops a trailing separator and dot segments', () => {
    expect(windowsToWsl('C:\\Program Files\\My App\\', 'Ubuntu')).toBe('/mnt/c/Program Files/My App');
    expect(windowsToWsl('C:\\a\\.\\b\\..\\c', 'Ubuntu')).toBe('/mnt/c/a/c');
    expect(windowsToWsl('\\\\?\\C:\\long\\path', 'Ubuntu')).toBe('/mnt/c/long/path');
  });

  it('maps both WSL shares of this distribution back to its Linux path', () => {
    expect(windowsToWsl('\\\\wsl.localhost\\Ubuntu-24.04\\home\\jan\\a b.txt', 'Ubuntu-24.04')).toBe('/home/jan/a b.txt');
    expect(windowsToWsl('\\\\wsl$\\Ubuntu-24.04\\home\\jan\\', 'Ubuntu-24.04')).toBe('/home/jan');
    expect(windowsToWsl('\\\\WSL.LOCALHOST\\ubuntu-24.04\\etc', 'Ubuntu-24.04')).toBe('/etc');
    expect(windowsToWsl('\\\\wsl.localhost\\Ubuntu', 'Ubuntu')).toBe('/');
  });

  it('refuses a network share, another distribution and relative paths', () => {
    for (const p of [
      '\\\\server\\share\\file.txt',
      '\\\\?\\UNC\\server\\share\\x',
      '\\\\wsl.localhost\\Debian\\home',
      'relative\\x',
      'C:relative',
      '/home/jan',
      '',
      'C:\\a\0b',
    ]) {
      expect(windowsToWsl(p, 'Ubuntu')).toBeNull();
    }
  });

  it('round-trips with wslToWindows', () => {
    for (const p of ['/mnt/c/Users/jan/a b', '/home/jan/repo', '/']) {
      const back = windowsToWsl(wslToWindows(p, 'Ubuntu-24.04')!, 'Ubuntu-24.04');
      expect(back).toBe(p);
    }
  });
});
