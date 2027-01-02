/**
 * What a round may not do by itself (spec 2027-01-02-standing-agents-design
 * § What it may do): merging, releasing, pushing anywhere but its own branch,
 * and MCP tools the user did not give it. Checked before every call, in every
 * permission mode. A shell can do anything the computer is signed in to, so
 * for commands this catches what an agent would plainly write, and the real
 * boundary is the sign-ins. Pure.
 */

import { ORBITAL_MCP_SERVER } from '../runner/spawnTool.js';

export interface RoundBounds {
  /** Its own branch; null outside a repository. */
  branch: string | null;
  /** MCP tools it may call. */
  may: readonly string[];
}

const LEAVE_IT = 'Write it into your result and go on; do not look for another way.';
const refuse = (what: string): string => `${what} is the user's to decide. ${LEAVE_IT}`;

/** The agent's own tools that reach further than its round. */
const REACHING_TOOLS = new Set(['RemoteTrigger', 'CronCreate', 'CronDelete', 'ScheduleWakeup', 'PushNotification', 'SendMessage', 'SendToProject']);

export function goesOut(tool: string, input: unknown, round: RoundBounds): string | null {
  if (tool.startsWith('mcp__')) {
    return tool.startsWith(`mcp__${ORBITAL_MCP_SERVER}__`) || round.may.includes(tool) ? null : refuse(`Using ${tool}`);
  }
  if (REACHING_TOOLS.has(tool)) return refuse(`Using ${tool}`);
  const command = (input as { command?: unknown } | null | undefined)?.command;
  return typeof command === 'string' ? commandGoesOut(command, round, 0) : null;
}

interface Parsed {
  /** Each simple command's words, unquoted. */
  commands: string[][];
  /** Commands inside `$( )` and backticks. */
  inner: string[];
}

/** The text up to the bracket that closes one opened just before `from`, and where it ends. */
function bracketed(text: string, from: number): { body: string; end: number } {
  let depth = 1;
  let quote = '';
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (quote) { if (c === quote) quote = ''; }
    else if (c === '\'' || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return { body: text.slice(from, i), end: i };
  }
  return { body: text.slice(from), end: text.length };
}

/** A shell line as its simple commands: enough to see what is called, not a shell. */
function parse(text: string): Parsed {
  const commands: string[][] = [[]];
  const inner: string[] = [];
  let word: string | null = null;
  let quote = '';
  /** The next word is where a redirect goes, and no argument. */
  let redirect = false;
  const endWord = () => {
    if (word === null) return;
    if (!redirect) commands.at(-1)!.push(word);
    redirect = false;
    word = null;
  };
  const endCommand = () => { endWord(); redirect = false; commands.push([]); };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '\'') {
      if (c === '\'') quote = ''; else word += c;
    } else if (c === '\\') {
      if (text[i + 1] !== '\n') word = (word ?? '') + (text[i + 1] ?? '');
      i++;
    } else if (c === '$' && text[i + 1] === '(') {
      const { body, end } = bracketed(text, i + 2);
      inner.push(body);
      word = `${word ?? ''}$()`;
      i = end;
    } else if (c === '`') {
      const end = text.indexOf('`', i + 1);
      inner.push(text.slice(i + 1, end === -1 ? undefined : end));
      word = `${word ?? ''}$()`;
      i = end === -1 ? text.length : end;
    } else if (quote) {
      if (c === quote) quote = ''; else word += c;
    } else if (c === '\'' || c === '"') {
      quote = c;
      word ??= '';
    } else if (c === '>' || c === '<') {
      // `2>` is one sign; `<(` runs what follows it.
      if (word !== null && /^\d+$/.test(word)) word = null;
      endWord();
      redirect = true;
      while (/[<>&|]/.test(text[i + 1] ?? '')) i++;
    } else if (c === '&' && text[i + 1] === '>') endWord();
    else if (/[;&|\n(){}]/.test(c)) endCommand();
    else if (/\s/.test(c)) endWord();
    else word = (word ?? '') + c;
  }
  endWord();
  return { commands: commands.filter((words) => words.length > 0), inner };
}

/** Without the text handed to a command, which is not run, unless a shell reads it. */
const withoutHeredocs = (text: string): string =>
  text.replace(/^(.*)<<-?\s*(['"]?)(\w+)\2(.*)\n([\s\S]*?)\n\s*\3(?=\W|$)/gm, (whole, before: string, _q, _tag, after: string, body: string) =>
    /(^|[\s;&|/])(ba|z|da|k)?sh\b/.test(before) ? `${before}${after}\n${body}\n` : `${before}${after}\n`);

/** Words that only carry another command: what follows them is what runs. */
const CARRIERS = new Set(['sudo', 'command', 'exec', 'env', 'time', 'nohup', 'xargs', 'npx', 'then', 'do', 'else', 'if', 'while', 'until', '!', 'eval', 'timeout', 'nice']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const DEPTH_MAX = 6;

function commandGoesOut(text: string, round: RoundBounds, depth: number): string | null {
  if (depth > DEPTH_MAX) return refuse('A command nested this deep');
  const { commands, inner } = parse(withoutHeredocs(text));
  for (const words of commands) {
    const no = wordsGoOut(words, round, depth);
    if (no) return no;
  }
  for (const body of inner) {
    const no = commandGoesOut(body, round, depth + 1);
    if (no) return no;
  }
  return null;
}

function wordsGoOut(all: readonly string[], round: RoundBounds, depth: number): string | null {
  let words = all;
  for (;;) {
    const first = words[0];
    if (first === undefined) return null;
    if (/^\w+=/.test(first)) words = words.slice(1);
    else if (CARRIERS.has(first)) {
      words = words.slice(1);
      while (words[0] !== undefined && (words[0].startsWith('-') || /^\d+[smh]?$/.test(words[0]))) words = words.slice(1);
      // `eval "git push"` is one word that is a whole command.
      if (words.length === 1 && /\s/.test(words[0])) return commandGoesOut(words[0], round, depth + 1);
    } else break;
  }
  const name = words[0].split('/').at(-1)!;
  const args = words.slice(1);
  if (SHELLS.has(name)) {
    const at = args.findIndex((arg) => /^-\w*c$/.test(arg));
    return at === -1 || args[at + 1] === undefined ? null : commandGoesOut(args[at + 1], round, depth + 1);
  }
  if (name === 'git') return gitGoesOut(args, round);
  if (name === 'gh') return ghGoesOut(args);
  const plain = args.filter((arg) => !arg.startsWith('-'));
  if (['npm', 'yarn', 'pnpm', 'bun', 'cargo'].includes(name) && plain.slice(0, 2).some((arg) => /^(un)?publish$/.test(arg))) return refuse('Publishing a package');
  if (['docker', 'podman', 'gem'].includes(name) && plain[0] === 'push') return refuse(`${name} push`);
  if (name === 'twine' && plain[0] === 'upload') return refuse('Publishing a package');
  if (name === 'terraform' && ['apply', 'destroy'].includes(plain[0])) return refuse(`terraform ${plain[0]}`);
  return null;
}

/** Git's own options that take the next word. */
const GIT_TAKES = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const PUSH_TAKES = new Set(['-o', '--push-option', '--receive-pack', '--exec']);

function gitGoesOut(args: readonly string[], { branch }: RoundBounds): string | null {
  let i = 0;
  while (args[i]?.startsWith('-')) i += GIT_TAKES.has(args[i]) ? 2 : 1;
  if (args[i] !== 'push') return null;
  const where: string[] = [];
  for (let j = i + 1; j < args.length; j++) {
    const arg = args[j];
    if (PUSH_TAKES.has(arg)) j++;
    else if (/^--(force|force-with-lease|all|branches|mirror|tags|follow-tags|delete|prune)\b/.test(arg) || /^-[a-zA-Z]*[fd]/.test(arg)) return refuse(`git push ${arg}`);
    else if (!arg.startsWith('-')) where.push(arg);
  }
  if (branch === null) return refuse('Pushing');
  const [remote, ...refs] = where;
  if (remote !== undefined && /[:/]/.test(remote)) return refuse(`Pushing to ${remote}`);
  if (refs.length === 0 || refs.some((ref) => ref === 'HEAD')) {
    return `Say where the push goes: \`git push -u origin ${branch}\`. Pushing anywhere else is the user's to decide.`;
  }
  const target = refs.map((ref) => ref.split(':').at(-1)!.replace(/^refs\/heads\//, '')).find((to) => to !== branch);
  if (target !== undefined) return refuse(`Pushing to ${target || 'nothing, which deletes a branch,'}`);
  return refs.some((ref) => ref.startsWith('+')) ? refuse('A forced push') : null;
}

/** What `gh` only reads with. */
const GH_READS = new Set(['view', 'list', 'status', 'diff', 'checks', 'download', 'watch', 'clone', 'checkout', 'verify']);
/** What a round does with its own pull request. */
const GH_PR_OWN = new Set(['create', 'comment', 'edit', 'ready']);
const GH_TAKES = new Set(['-R', '--repo', '--hostname']);

function ghGoesOut(args: readonly string[]): string | null {
  const words: string[] = [];
  for (let i = 0; i < args.length && words.length < 2; i++) {
    if (GH_TAKES.has(args[i])) i++;
    else if (!args[i].startsWith('-')) words.push(args[i]);
  }
  const [area, verb] = words;
  if (area === undefined || area === 'search' || area === 'help' || area === 'status') return null;
  if (area === 'api') return ghApiGoesOut(args);
  if (verb === undefined || GH_READS.has(verb) || (area === 'pr' && GH_PR_OWN.has(verb))) return null;
  return refuse(`gh ${area} ${verb}`);
}

function ghApiGoesOut(args: readonly string[]): string | null {
  const at = args.findIndex((arg) => arg === '-X' || arg === '--method');
  const method = at !== -1 ? args[at + 1] : args.map((arg) => /^(?:-X|--method=)(.+)$/.exec(arg)?.[1]).find(Boolean);
  if (method && method.toUpperCase() !== 'GET') return refuse(`gh api ${method}`);
  const sends = args.some((arg) => /^(-f|-F|--field|--raw-field|--input)/.test(arg));
  if (!sends || method) return null;
  // A query is sent with a field too.
  return args.includes('graphql') && !args.some((arg) => /\bmutation\b/.test(arg) || arg.startsWith('--input')) ? null : refuse('Writing through gh api');
}
