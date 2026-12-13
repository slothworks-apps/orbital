import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decideWslStart,
  decodeWslOutput,
  describeDistroChoice,
  parseProbe,
  parseRememberedDistro,
  PROBE_SCRIPT,
  probeArgv,
  serializeRememberedDistro,
  wslCandidates,
  type DistroProbe,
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

  it('installs the carried package as root from stdin, sbin on PATH, without double quotes', () => {
    expect(ROOT_PATH.split(':')).toEqual(expect.arrayContaining(['/usr/sbin', '/sbin']));
    const argv = installArgv('Ubuntu', 42753416);
    expect(argv.slice(0, 9)).toEqual(['-d', 'Ubuntu', '-u', 'root', '--exec', 'env', `PATH=${ROOT_PATH}`, 'sh', '-c']);
    expect(argv[9]).toContain('dpkg -i $f');
    expect(argv[9]).toContain('-ne 42753416');
    expect(argv[9]).not.toContain('"');
    expect(argv[9]).not.toContain('/mnt/');
    for (const size of [0, -1, 1.5]) expect(() => installArgv('Ubuntu', size)).toThrow();
  });

  it.skipIf(!hasSh)('installs only a copy that arrived whole, and removes it either way', () => {
    // The same script, with dpkg standing in as a command that reports its file.
    const run = (input: Buffer, size: number) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'install-'));
      const dpkg = path.join(dir, 'dpkg');
      writeFileSync(dpkg, '#!/bin/sh\necho installed $(wc -c < $2)\n');
      chmodSync(dpkg, 0o755);
      try {
        const out = execFileSync('sh', ['-c', installArgv('Ubuntu', size)[9]], {
          input,
          encoding: 'utf8',
          env: { PATH: `${dir}:/usr/bin:/bin`, TMPDIR: dir },
        });
        return { code: 0, out, left: readdirSync(dir).length };
      } catch (err) {
        return { code: (err as { status: number }).status, out: '', left: readdirSync(dir).length };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const bytes = Buffer.from([0, 1, 2, 255, 13, 10, 26, 0]);
    expect(run(bytes, bytes.length)).toMatchObject({ code: 0, left: 1 });
    expect(run(bytes, bytes.length).out.trim()).toBe(`installed ${bytes.length}`);
    expect(run(bytes, bytes.length + 1)).toMatchObject({ code: 72, left: 1 });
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
  const none = { remembered: null, probes: {} };
  const decide = (list: string, extra: Partial<Parameters<typeof decideWslStart>[0]> = {}) =>
    decideWslStart({ status: ok(''), list: ok(list), ...none, ...extra });
  const probe = (claude: boolean, orbital = false, user = 'jan'): DistroProbe => ({ claude, orbital, user, home: null, drives: null });

  // A default another tool installed, a second distribution with Windows
  // drives not mounted and no Claude Code (listed first), and the user's own.
  const THREE = '  NAME STATE VERSION\n* docker-desktop Stopped 2\n  isolated Running 2\n  Ubuntu Running 2\n';

  it('takes the only distribution where Claude Code is installed, whatever the list order', () => {
    const probes = { isolated: probe(false, false, 'root'), Ubuntu: probe(true) };
    expect(decide(THREE, { probes })).toEqual({ kind: 'ready', distro: 'Ubuntu', why: 'claude' });
    const reordered = '* Ubuntu Running 2\n  isolated Running 2\n  docker-desktop Stopped 2\n';
    expect(decide(reordered, { probes })).toEqual({ kind: 'ready', distro: 'Ubuntu', why: 'claude' });
  });

  it('keeps the choice the user made, while it is still a candidate', () => {
    const probes = { isolated: probe(false), Ubuntu: probe(true) };
    expect(decide(THREE, { remembered: 'isolated', probes })).toEqual({ kind: 'ready', distro: 'isolated', why: 'remembered' });
    expect(decide(THREE, { remembered: 'docker-desktop', probes }).kind).toBe('ready');
    expect(decide(THREE, { remembered: 'gone', probes })).toEqual({ kind: 'ready', distro: 'Ubuntu', why: 'claude' });
  });

  it('keeps the distribution Orbital’s server is already installed in, ahead of Claude Code', () => {
    const probes = { isolated: probe(false, true), Ubuntu: probe(true) };
    expect(decide(THREE, { probes })).toEqual({ kind: 'ready', distro: 'isolated', why: 'orbital-installed' });
  });

  it('falls back to the WSL default, then to the only candidate', () => {
    const list = '* Ubuntu Running 2\n  Debian Stopped 2\n';
    expect(decide(list, { probes: { Ubuntu: probe(true), Debian: probe(true) } })).toEqual({
      kind: 'ready',
      distro: 'Ubuntu',
      why: 'default',
    });
    expect(decide('* docker-desktop Running 2\n  Ubuntu Stopped 2\n')).toEqual({ kind: 'ready', distro: 'Ubuntu', why: 'only' });
  });

  it('asks when the evidence does not decide, saying what each holds', () => {
    const result = decide(THREE, { probes: { isolated: probe(false, false, 'root'), Ubuntu: null } });
    expect(result).toEqual({
      kind: 'choose',
      candidates: [
        { name: 'isolated', isDefault: false, claude: false, orbital: false, root: true },
        { name: 'Ubuntu', isDefault: false, claude: false, orbital: false, root: false },
      ],
    });
  });

  it('asks on "Use another distribution" whenever there is more than one', () => {
    const probes = { isolated: probe(false), Ubuntu: probe(true) };
    expect(decide(THREE, { probes, remembered: 'Ubuntu', forceChoice: true }).kind).toBe('choose');
    expect(decide('* Ubuntu Running 2\n', { forceChoice: true })).toEqual({ kind: 'ready', distro: 'Ubuntu', why: 'default' });
  });

  it('asks for WSL 2 when the only usable distributions are WSL 1, the default first', () => {
    expect(decide('  Old Stopped 1\n* Older Stopped 1\n')).toEqual({ kind: 'wsl1', distro: 'Older' });
    // A WSL 2 candidate is used rather than a WSL 1 default.
    expect(decide('* Old Stopped 1\n  Ubuntu Stopped 2\n')).toEqual({ kind: 'ready', distro: 'Ubuntu', why: 'only' });
  });

  it('says WSL is missing when there is no wsl.exe, or it fails and lists nothing', () => {
    const missing: WslCall = { spawn: 'missing', code: null, stdout: '' };
    expect(decideWslStart({ status: missing, list: missing, ...none })).toEqual({ kind: 'wsl-missing' });
    expect(decideWslStart({ status: ok('not installed', 1), list: ok('not installed', 1), ...none })).toEqual({
      kind: 'wsl-missing',
    });
  });

  it('says there is no distribution when WSL works and lists none', () => {
    expect(decideWslStart({ status: ok('Default Version: 2'), list: ok('no installed distributions', -1), ...none })).toEqual({
      kind: 'no-distro',
    });
  });

  it('never picks a distribution another tool installed for itself', () => {
    for (const name of ['docker-desktop', 'docker-desktop-data', 'rancher-desktop', 'rancher-desktop-data', 'podman-machine-default']) {
      expect(isUsableDistro(name)).toBe(false);
    }
    expect(isUsableDistro('Ubuntu-24.04')).toBe(true);
    expect(wslCandidates({ status: ok(''), list: ok(THREE) })).toMatchObject({
      kind: 'candidates',
      candidates: [{ name: 'isolated' }, { name: 'Ubuntu' }],
    });
  });

  it('asks for Ubuntu when only tool distributions are installed', () => {
    expect(decide('* docker-desktop Running 2\n  docker-desktop-data Stopped 2\n')).toEqual({ kind: 'needs-ubuntu' });
  });

  it('trusts listed rows even when --status failed', () => {
    expect(decideWslStart({ status: ok('', 1), list: ok('* Ubuntu Running 2\n'), ...none })).toMatchObject({
      kind: 'ready',
      distro: 'Ubuntu',
    });
  });
});

describe('probe', () => {
  it('asks the login shell, without double quotes', () => {
    const argv = probeArgv('Ubuntu');
    expect(argv.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--exec', 'sh', '-lc']);
    expect(argv[5]).not.toContain('"');
    expect(argv[5]).toContain('$HOME/.local/bin/claude');
  });

  it('reads what it said; anything unsaid is no', () => {
    expect(parseProbe('claude=yes\norbital=no\nuser=jan\nhome=/home/jan\ndrives=yes\n')).toEqual({
      claude: true,
      orbital: false,
      user: 'jan',
      home: '/home/jan',
      drives: true,
    });
    expect(parseProbe('Welcome to Ubuntu!\nclaude=no\r\norbital=yes\nuser=root\nhome=/root\ndrives=no')).toEqual({
      claude: false,
      orbital: true,
      user: 'root',
      home: '/root',
      drives: false,
    });
    expect(parseProbe('home=relative')).toEqual({ claude: false, orbital: false, user: null, home: null, drives: null });
  });

  it.skipIf(!hasSh)('finds Claude Code at ~/.local/bin even off the PATH', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'probe-'));
    mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    const bin = path.join(home, '.local', 'bin', 'claude');
    writeFileSync(bin, '#!/bin/sh\n');
    chmodSync(bin, 0o755);
    const run = (h: string) =>
      parseProbe(execFileSync('sh', ['-c', PROBE_SCRIPT], { encoding: 'utf8', env: { HOME: h, PATH: '/usr/bin:/bin' } }));
    expect(run(home).claude).toBe(true);
    expect(run(path.join(home, 'nobody')).claude).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });
});

describe('remembered distribution', () => {
  it('reads back what it wrote, and nothing that is not a distribution name', () => {
    expect(parseRememberedDistro(serializeRememberedDistro('Ubuntu-24.04'))).toBe('Ubuntu-24.04');
    for (const text of [null, '', '{', '{"distro":"-u"}', '{"distro":7}', '[]']) expect(parseRememberedDistro(text)).toBeNull();
  });
});

describe('describeDistroChoice', () => {
  it('names the distribution and why, in one line', () => {
    expect(describeDistroChoice('Ubuntu', 'claude')).toBe(
      'Orbital runs its server in the WSL distribution Ubuntu: the only one where Claude Code is installed.',
    );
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
