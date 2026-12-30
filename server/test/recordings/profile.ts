import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { cliDefaultDir, normalizeClaudeDirPath } from '../../src/claudeDirs/paths.js';
import { REPLAY_TMP, type Identity } from './clean.js';
import { REPLAY_CWD } from './replay.js';

/** The Claude profile the recordings are made under: which one may be used, and what is private about it. */

// The native one also undoes a different spelling on a disk that ignores case.
const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);

function isInside(path: string, dir: string): boolean {
  const way = relative(dir, path);
  return way === '' || (!way.startsWith('..') && !isAbsolute(way));
}

/**
 * The directory to record under, or an error. It has to be said, and it is
 * never the CLI's own: a recording would carry that profile's plugins, hooks,
 * memory and account into a public repository. Links are followed first.
 */
export function recordingProfile(given: string | undefined, home: string = homedir()): string {
  if (!given) throw new Error('say which Claude profile to record under: --config-dir <folder>');
  const dir = normalizeClaudeDirPath(given, home);
  if (!dir) throw new Error(`--config-dir has to be an absolute path, not ${given}`);
  const own = cliDefaultDir(home);
  if ([dir, real(dir)].some((d) => [own, real(own)].some((o) => isInside(d, o)))) {
    throw new Error(`${given} is the Claude directory in everyday use; recordings need a profile of their own`);
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`${dir} does not exist; log in there first (docs/ops/record-claude-sessions-for-the-tests.md)`);
  }
  return dir;
}

/** The parts of a `.claude.json` that say whose it is. */
const ACCOUNT_FIELDS = ['accountUuid', 'emailAddress', 'organizationUuid', 'organizationName', 'displayName', 'fullName'];

function accountWords(configDir: string): string[] {
  const file = join(configDir, '.claude.json');
  if (!existsSync(file)) return [];
  const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, any>;
  return [...ACCOUNT_FIELDS.map((field) => json.oauthAccount?.[field] as unknown), json.userID as unknown]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '');
}

/**
 * Everything known to be private about this machine and this profile. `extra`
 * is what only a person knows, such as their full name. Without an account in
 * the profile there is nothing to look for, and so no recording.
 */
export function identityOf(configDir: string, cwd: string, extra: string[] = []): Identity {
  const account = accountWords(configDir);
  if (account.length === 0) throw new Error(`${configDir} names no account; log in there first`);
  const both = (path: string, as: string) => [...new Set([path, real(path)])].map((p) => ({ path: p, as }));
  const host = hostname();
  return {
    paths: [
      ...both(cwd, REPLAY_CWD), ...both(configDir, '/work/claude'), ...both(homedir(), '/work/home'), ...both(tmpdir(), REPLAY_TMP),
    ],
    words: [
      ...[...account, ...extra].map((value) => ({ value, as: 'removed' })),
      { value: userInfo().username, as: 'someone' },
      ...[...new Set([host, host.split('.')[0]])].map((value) => ({ value, as: 'host' })),
    ].filter(({ value }) => value.length > 1),
  };
}

/**
 * The variables a recorded session gets: enough to run and to find its login,
 * and nothing else of the shell's. The account's own connectors and the CLI's
 * memory are off: both would bring something of the person into the session.
 */
export function recordingEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM'];
  return {
    ...Object.fromEntries(kept.flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]]))),
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  };
}
