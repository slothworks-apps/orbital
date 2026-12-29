import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fallbackPathDirs } from './loginPath.js';
import { isExecutableFile } from './shell.js';

/** The first program called `name`: on the PATH, then where such programs commonly live, then in `alsoIn`. */
export function findProgram(name: string, { pathVar, home, isExecutable = isExecutableFile, alsoIn = [], skip = () => false }: {
  pathVar: string | undefined;
  home: string;
  isExecutable?: (path: string) => boolean;
  alsoIn?: readonly string[];
  /** Directories of the PATH not to look in. */
  skip?: (dir: string) => boolean;
}): string | null {
  const onPath = (pathVar ?? '').split(delimiter).filter((dir) => dir !== '' && !skip(dir));
  return [...onPath, ...fallbackPathDirs(home), ...alsoIn].map((dir) => join(dir, name)).find(isExecutable) ?? null;
}

const entries = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const newestFirst = (a: string, b: string): number => b.localeCompare(a, 'en', { numeric: true });

/**
 * Where npm puts the programs it installs for a user. A server that no login
 * shell started, as a service on Linux, has none of these on its PATH.
 */
export function npmProgramDirs(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const versions = join(env.NVM_DIR || join(home, '.nvm'), 'versions', 'node');
  return [
    ...(env.NPM_CONFIG_PREFIX ? [join(env.NPM_CONFIG_PREFIX, 'bin')] : []),
    join(home, '.npm-global', 'bin'), join(home, '.volta', 'bin'), join(home, '.bun', 'bin'), join(home, '.local', 'share', 'pnpm'),
    ...entries(versions).sort(newestFirst).map((version) => join(versions, version, 'bin')),
  ];
}

/** Where the drives of Windows are mounted, from Linux's `/proc/mounts`; spaces and backslashes are written in octal there. */
export function windowsMounts(mounts: string): string[] {
  return mounts.split('\n').flatMap((line) => {
    const [source, dir, type, options] = line.split(' ');
    const isDrive = (type === '9p' || type === 'drvfs') && (/^[A-Za-z]:/.test(source) || /path=[A-Za-z]:/.test(options ?? ''));
    return isDrive ? [dir.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)))] : [];
  });
}

/**
 * Whether a directory is on a drive of Windows, whose PATH WSL adds to its
 * own: a program there is the one for Windows, or a script that wants its Node.
 */
export function onWindowsDrive(): (dir: string) => boolean {
  if (process.platform !== 'linux') return () => false;
  let mounts: string[];
  try {
    mounts = windowsMounts(readFileSync('/proc/mounts', 'utf8'));
  } catch {
    return () => false;
  }
  return (dir) => mounts.some((mount) => dir === mount || dir.startsWith(`${mount}/`));
}
