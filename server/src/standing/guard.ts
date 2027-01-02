/**
 * What a round may not do by itself (spec 2027-01-02-standing-agents-design §
 * What it may do). Two layers, one rule set (rules.ts): this one reads the
 * text of each shell line before it runs and explains the refusal in the
 * round's own words; the shims on the round's PATH judge the real program and
 * its arguments when it runs (shims.ts). Checked before every call, in every
 * permission mode. Neither layer is a sandbox: a program named by its absolute
 * path, or an HTTP client the round writes, is not stopped (adr
 * a-standing-agent-works-in-rounds). Pure.
 */

import { ORBITAL_MCP_SERVER } from '../runner/spawnTool.js';
import { LEAVE_IT, programGoesOut, reachesOrbital, refuse, type RoundBounds } from './rules.js';

export type { RoundBounds } from './rules.js';

/** The agent's own tools that reach further than its round. */
const REACHING_TOOLS = new Set(['RemoteTrigger', 'CronCreate', 'CronDelete', 'ScheduleWakeup', 'PushNotification', 'SendMessage', 'SendToProject']);
const RESOURCE_TOOLS = new Set(['ListMcpResourcesTool', 'ReadMcpResourceTool']);

export function goesOut(tool: string, input: unknown, round: RoundBounds): string | null {
  if (tool.startsWith('mcp__')) {
    return tool.startsWith(`mcp__${ORBITAL_MCP_SERVER}__`) || round.may.includes(tool) ? null : refuse(`Using ${tool}`);
  }
  if (RESOURCE_TOOLS.has(tool)) return resourceGoesOut(input, round);
  if (REACHING_TOOLS.has(tool)) return refuse(`Using ${tool}`);
  const command = (input as { command?: unknown } | null | undefined)?.command;
  return typeof command === 'string' ? commandGoesOut(command, round, 0) : null;
}

/** A resource is judged by the server it comes from: the ones the agent was given, and Orbital's own. */
function resourceGoesOut(input: unknown, round: RoundBounds): string | null {
  const server = (input as { server?: unknown } | null | undefined)?.server;
  if (typeof server !== 'string' || server === '') return refuse('Reading the resources of every server');
  if (server === ORBITAL_MCP_SERVER || round.may.some((tool) => tool.startsWith(`mcp__${server}__`))) return null;
  return refuse(`Reading a resource of ${server}`);
}

interface Parsed {
  /** Each simple command's words, unquoted. */
  commands: string[][];
  /** Commands inside `$( )` and backticks. */
  inner: string[];
  /** A quote or a bracket that never closes: the words after it are not known. */
  open: boolean;
}

/** The text up to the bracket that closes one opened just before `from`, and whether it closed. */
function bracketed(text: string, from: number): { body: string; end: number; closed: boolean } {
  let depth = 1;
  let quote = '';
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (quote) { if (c === quote) quote = ''; }
    else if (c === '\'' || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return { body: text.slice(from, i), end: i, closed: true };
  }
  return { body: text.slice(from), end: text.length, closed: false };
}

/** Every `$( )` and backtick in a text that the shell expands. */
function expansionsOf(text: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '(') {
      const { body, end } = bracketed(text, i + 2);
      found.push(body);
      i = end;
    } else if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      found.push(text.slice(i + 1, end === -1 ? undefined : end));
      i = end === -1 ? text.length : end;
    }
  }
  return found;
}

/** A shell line as its simple commands: enough to see what is called, not a shell. */
function parse(text: string): Parsed {
  const commands: string[][] = [[]];
  const inner: string[] = [];
  let open = false;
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
      const { body, end, closed } = bracketed(text, i + 2);
      if (!closed) open = true;
      inner.push(body);
      word = `${word ?? ''}$()`;
      i = end;
    } else if (c === '`') {
      const end = text.indexOf('`', i + 1);
      if (end === -1) open = true;
      inner.push(text.slice(i + 1, end === -1 ? undefined : end));
      word = `${word ?? ''}$()`;
      i = end === -1 ? text.length : end;
    } else if (quote) {
      if (c === quote) quote = ''; else word += c;
    } else if (c === '\'' || c === '"') {
      quote = c;
      word ??= '';
    } else if (c === '#' && word === null) {
      // A comment runs to the end of its line; the newline still ends a command.
      const nl = text.indexOf('\n', i);
      i = nl === -1 ? text.length : nl - 1;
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
  if (quote !== '') open = true;
  return { commands: commands.filter((words) => words.length > 0), inner, open };
}

/**
 * A heredoc's body is text, not a command, unless a shell reads it (then it is
 * a script) or it is unquoted, where the shell still runs its `$( )`. A quoted
 * body that no shell reads is dropped.
 */
function withoutHeredocs(text: string): { text: string; inner: string[] } {
  const inner: string[] = [];
  const out = text.replace(/^(.*)<<-?\s*(['"]?)(\w+)\2(.*)\n([\s\S]*?)\n\s*\3(?=\W|$)/gm, (_whole, before: string, quoteMark: string, _tag, after: string, body: string) => {
    if (/(^|[\s;&|/])(ba|z|da|k)?sh\b/.test(before)) return `${before}${after}\n${body}\n`;
    if (quoteMark === '') inner.push(...expansionsOf(body));
    return `${before}${after}\n`;
  });
  return { text: out, inner };
}

/** Words that only carry another command: what follows them is what runs. */
const CARRIERS = new Set(['sudo', 'doas', 'command', 'exec', 'env', 'time', 'nohup', 'xargs', 'nice', 'ionice', 'timeout', 'stdbuf', 'caffeinate', 'chronic', 'flock', 'builtin', 'coproc', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'eval']);
/** The flags of those carriers that take the next word as their value. */
const VALUE_FLAGS = new Set(['-u', '-g', '-C', '-s', '-n', '-I', '-P', '-S', '-L', '-R', '-r', '-e', '-o', '-a', '-t', '-T', '-E', '-k', '-p', '-m', '-c', '--user', '--group', '--chdir', '--signal', '--max-args', '--replace', '--arg-file', '--kill-after']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const DEPTH_MAX = 6;
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);

function commandGoesOut(text: string, round: RoundBounds, depth: number): string | null {
  if (depth > DEPTH_MAX) return refuse('A command nested this deep');
  const reach = reachesOrbital(text, round);
  if (reach) return reach;
  const heredocs = withoutHeredocs(text);
  const { commands, inner, open } = parse(heredocs.text);
  if (open) return `A command with a quote or a bracket that never closes cannot be checked, so it is refused. ${LEAVE_IT}`;
  for (const words of commands) {
    const no = wordsGoOut(words, round, depth);
    if (no) return no;
  }
  for (const body of [...inner, ...heredocs.inner]) {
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
    if (/^PATH=/.test(first)) return refuse('Changing the search path');
    if (/^\w+=/.test(first)) words = words.slice(1);
    else if (first === 'export' || first === 'declare') return words.some((word) => /^PATH(=|$)/.test(word)) ? refuse('Changing the search path') : null;
    else if (first === 'find') return findGoesOut(words.slice(1), round, depth);
    else if (CARRIERS.has(first)) {
      words = words.slice(1);
      // `eval "git push"`, and `eval git push`, are whole commands.
      if (first === 'eval') return words.length === 0 ? null : commandGoesOut(words.join(' '), round, depth + 1);
      while (words[0] !== undefined && (words[0].startsWith('-') || /^\d+[smhd]?$/.test(words[0]) || /^\w+=/.test(words[0]))) {
        if (/^PATH=/.test(words[0])) return refuse('Changing the search path');
        words = words.slice(VALUE_FLAGS.has(words[0]) ? 2 : 1);
      }
      if (words.length === 1 && /\s/.test(words[0])) return commandGoesOut(words[0], round, depth + 1);
    } else break;
  }
  const name = words[0].split('/').at(-1)!;
  const args = words.slice(1);
  if (SHELLS.has(name)) {
    const at = args.findIndex((arg) => /^-\w*c$/.test(arg));
    if (at !== -1) return args[at + 1] === undefined ? null : commandGoesOut(args[at + 1], round, depth + 1);
    // A shell that reads its commands from its input, such as a pipe into it, runs what it is given unseen.
    return args.some((arg) => !arg.startsWith('-')) ? null : refuse('A shell that reads its commands from its input');
  }
  const called = programGoesOut(name, args, round);
  if (called || (name !== 'npx' && name !== 'bunx')) return called;
  // `npx CMD …` runs CMD, which is judged as the command it is.
  const at = args.findIndex((arg) => !arg.startsWith('-'));
  return at === -1 ? null : wordsGoOut(args.slice(at), round, depth + 1);
}

/** `find … -exec CMD … ;` runs CMD once for each file. */
function findGoesOut(args: readonly string[], round: RoundBounds, depth: number): string | null {
  const at = args.findIndex((arg) => FIND_EXEC.has(arg));
  if (at === -1) return null;
  const end = args.findIndex((arg, i) => i > at && (arg === ';' || arg === '+'));
  return wordsGoOut(args.slice(at + 1, end === -1 ? undefined : end), round, depth + 1);
}
