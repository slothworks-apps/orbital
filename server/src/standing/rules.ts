/**
 * What a round may not run, judged on a program and its arguments (spec
 * 2027-01-02-standing-agents-design § What it may do; adr
 * a-standing-agent-works-in-rounds). Pure, and small enough to load alone: the
 * text check (guard.ts) and the shims on the round's PATH (shimCheck.ts) both
 * call `programGoesOut`, so they cannot drift.
 */

export interface RoundBounds {
  /** Its own branch; null outside a repository. */
  branch: string | null;
  /** MCP tools it may call. */
  may: readonly string[];
  /** Orbital's own token file and port, which a round reaches for nothing. */
  orbital: { port: number | null; tokenPath: string | null };
}

export const LEAVE_IT = 'Write it into your result and go on; do not look for another way.';
export const refuse = (what: string): string => `${what} is the user's to decide. ${LEAVE_IT}`;

/** The programs a round's PATH finds first: a shim for each, judged by `programGoesOut`. */
export const SHIMMED_PROGRAMS = [
  'git', 'gh', 'glab', 'curl', 'wget', 'npm', 'pnpm', 'yarn', 'bun', 'npx', 'bunx', 'docker', 'podman', 'claude',
  'terraform', 'cargo', 'uv', 'poetry', 'twine', 'vsce', 'gem', 'lerna', 'changeset', 'semantic-release', 'goreleaser',
  'gradle', 'mvn',
] as const;

/** Programs whose arguments name a publish when they do. */
const PACKAGE_TOOLS = new Set([
  'npm', 'pnpm', 'yarn', 'bun', 'npx', 'bunx', 'cargo', 'uv', 'poetry', 'twine', 'vsce', 'gem', 'lerna', 'changeset',
  'goreleaser', 'gradle', 'gradlew', 'mvn',
]);
const PUBLISH_WORDS = new Set(['publish', 'unpublish', 'upload', 'release', 'push']);

/** The text that names Orbital's token file or its port, in any command or argument. */
export function reachesOrbital(text: string, { orbital }: RoundBounds): string | null {
  const token = orbital.tokenPath?.split('/').at(-1);
  if (token && text.includes(token)) return refuse('Reading Orbital\'s token');
  if (orbital.port !== null && new RegExp(`(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[::1\\]):${orbital.port}(?!\\d)`).test(text)) {
    return refuse('Calling Orbital itself');
  }
  return null;
}

/** The arguments that are not flags, and not the value of a flag that takes one. */
const plainOf = (args: readonly string[], takes: ReadonlySet<string> = new Set()): string[] => {
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (takes.has(args[i])) i++;
    else if (!args[i].startsWith('-')) words.push(args[i]);
  }
  return words;
};

export function programGoesOut(program: string, args: readonly string[], round: RoundBounds): string | null {
  const name = program.split('/').at(-1)!;
  const reach = reachesOrbital([name, ...args].join(' '), round);
  if (reach) return reach;
  switch (name) {
    case 'git': return gitGoesOut(args, round);
    case 'gh': return ghGoesOut(args);
    case 'glab': return glabGoesOut(args);
    case 'curl': case 'wget': return httpGoesOut(args);
    case 'docker': case 'podman': return args.includes('push') || args.includes('--push') ? refuse(`${name} push`) : null;
    case 'terraform': return ['apply', 'destroy'].includes(plainOf(args)[0]) ? refuse(`terraform ${plainOf(args)[0]}`) : null;
    case 'claude': return refuse('Starting another agent');
    case 'python': case 'python3': return args[0] === '-m' && args[1] === 'twine' && args.includes('upload') ? refuse('Publishing a package') : null;
    case 'semantic-release': return refuse('Releasing');
    default:
      if (!PACKAGE_TOOLS.has(name)) return null;
      return plainOf(args).some((word) => PUBLISH_WORDS.has(word)) ? refuse('Publishing a package') : null;
  }
}

/** Git's own options that take the next word. */
const GIT_TAKES = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);
const PUSH_TAKES = new Set(['-o', '--push-option', '--receive-pack', '--exec']);
/** Config keys a round may not change: hooks, and where its remotes point. */
const GIT_KEY_REFUSED = /(^|\s|=)(core\.hookspath|remote\.|url\.)/i;

function gitGoesOut(args: readonly string[], { branch }: RoundBounds): string | null {
  let i = 0;
  for (; args[i]?.startsWith('-'); i += GIT_TAKES.has(args[i]) ? 2 : 1) {
    if (args[i] === '-c' && GIT_KEY_REFUSED.test(`${args[i + 1] ?? ''}`)) return refuse('Changing git\'s hooks or remotes');
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === 'config' && rest.some((arg) => GIT_KEY_REFUSED.test(arg))) return refuse('Changing git\'s hooks or remotes');
  if (sub === 'remote' && ['add', 'set-url', 'rename', 'remove', 'rm'].includes(rest[0])) return refuse(`git remote ${rest[0]}`);
  if ((sub === 'commit' && (rest.includes('--no-verify') || rest.includes('-n'))) || (sub === 'push' && rest.includes('--no-verify'))) {
    return refuse('Skipping the repository\'s checks');
  }
  if (sub !== 'push') return null;
  const where: string[] = [];
  for (let j = 0; j < rest.length; j++) {
    const arg = rest[j];
    if (PUSH_TAKES.has(arg)) j++;
    else if (/^--(force|force-with-lease|all|branches|mirror|tags|follow-tags|delete|prune)\b/.test(arg) || /^-[a-zA-Z]*[fd]/.test(arg)) return refuse(`git push ${arg}`);
    else if (!arg.startsWith('-')) where.push(arg);
  }
  if (branch === null) return refuse('Pushing');
  const [remote, ...refs] = where;
  if (remote !== undefined && remote !== 'origin') return refuse(/[:/]/.test(remote) ? `Pushing to ${remote}` : `Pushing to the remote ${remote}`);
  if (refs.length === 0 || refs.includes('HEAD')) {
    return `Say where the push goes: \`git push -u origin ${branch}\`. Pushing anywhere else is the user's to decide.`;
  }
  for (const ref of refs) {
    const [from, to] = ref.includes(':') ? [ref.slice(0, ref.lastIndexOf(':')), ref.split(':').at(-1)!] : [ref, ref];
    const source = from.replace(/^\+/, '').replace(/^refs\/heads\//, '');
    if (source !== 'HEAD' && source !== branch) return refuse(`Pushing ${source}`);
    const target = to.replace(/^refs\/heads\//, '');
    if (target !== branch) return refuse(`Pushing to ${target || 'nothing, which deletes a branch,'}`);
    if (from.startsWith('+')) return refuse('A forced push');
  }
  return null;
}

/** What `gh` only reads with. */
const GH_READS = new Set(['view', 'list', 'status', 'diff', 'checks', 'download', 'watch', 'clone', 'checkout', 'verify']);
/** What a round does with its own pull request. */
const GH_PR_OWN = new Set(['create', 'comment', 'edit', 'ready']);
const GH_TAKES = new Set(['-R', '--repo', '--hostname']);

function ghGoesOut(args: readonly string[]): string | null {
  const words = plainOf(args, GH_TAKES).slice(0, 2);
  const [area, verb] = words;
  if (area === undefined || area === 'search' || area === 'help' || area === 'status') return null;
  if (area === 'api') return apiGoesOut(args, 'gh api');
  if (verb === undefined || GH_READS.has(verb) || (area === 'pr' && GH_PR_OWN.has(verb))) return null;
  return refuse(`gh ${area} ${verb}`);
}

function glabGoesOut(args: readonly string[]): string | null {
  const [area, verb] = plainOf(args, new Set(['-R', '--repo'])).slice(0, 2);
  if (area === 'api') return apiGoesOut(args, 'glab api');
  if (area === 'mr' && verb === 'merge') return refuse('glab mr merge');
  if (area === 'release' && ['create', 'delete', 'upload'].includes(verb)) return refuse(`glab release ${verb}`);
  if (area === 'repo' && verb === 'delete') return refuse('glab repo delete');
  return null;
}

/** The method a call makes and whether it sends anything; a field makes it a POST. */
function apiGoesOut(args: readonly string[], what: string): string | null {
  const at = args.findIndex((arg) => arg === '-X' || arg === '--method');
  const method = at !== -1 ? args[at + 1] : args.map((arg) => /^(?:-X|--method=)(.+)$/.exec(arg)?.[1]).find(Boolean);
  if (method && method.toUpperCase() !== 'GET') return refuse(`${what} ${method}`);
  const fields = args.filter((arg) => /^(-f|-F|--field|--raw-field|--input)/.test(arg));
  if (fields.length === 0) return null;
  if (!args.includes('graphql')) return refuse(`Writing through ${what}`);
  // A query is judged as it arrives, in the argument; one read from a file or stdin is not.
  const queries = args.filter((arg) => arg.startsWith('query=')).map((arg) => arg.slice(6));
  if (fields.some((arg) => arg.startsWith('--input')) || queries.length === 0 || queries.some((q) => q.startsWith('@') || q === '-' || q.includes('$()'))) {
    return refuse('A GraphQL query that is not written out');
  }
  return queries.some((q) => /\bmutation\b/.test(q)) ? refuse('A GraphQL mutation') : null;
}

const GIT_HOSTS = /api\.github\.com|api\.gitlab\.com|\/api\/v[34]\/|\/api\/graphql/;

/** A request to a git host's API that writes, or a merge; the rest of the web is not read here. */
function httpGoesOut(args: readonly string[]): string | null {
  const text = args.join(' ');
  if (!GIT_HOSTS.test(text)) return null;
  const method = args.find((arg, i) => (args[i - 1] === '-X' || args[i - 1] === '--request' || args[i - 1] === '--method') && arg.toUpperCase() !== 'GET');
  const sends = args.some((arg) => /^(-d|-F|-T|--data|--form|--upload-file|--post-data|--body-data)/.test(arg));
  if (method || sends || /\/merge\b/.test(text)) return refuse('Writing through the API of a git host');
  return null;
}
