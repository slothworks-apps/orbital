import { ORBITAL_MCP_SERVER } from '../../src/runner/spawnTool.js';
import { isPlaceholderUuid, placeholderUuid } from './output.js';
import type { Entry } from './recording.js';

/**
 * Takes what is personal out of a recording, and looks for what is left (spec
 * 2026-12-29-more-than-one-ai-provider-design § Step 1, Privacy). The
 * repository is public, so where the two are in doubt they remove: a
 * recording that lost a harmless word still replays.
 *
 * `clean` and `findPrivate` do not share their notion of "gone": the first
 * replaces, the second searches the result for the patterns and for every
 * known private value anew.
 */

/** What is known to be private about the machine and the account a recording was made on. */
export interface Identity {
  /** Folders and the name each is given instead. */
  paths: Array<{ path: string; as: string }>;
  /** Names, addresses and ids, and what each is replaced with. */
  words: Array<{ value: string; as: string }>;
}

/** What a temporary folder becomes. Not a name with `/tmp` in it, which a second look would take for the real one. */
export const REPLAY_TMP = '/work/scratch';

export const NO_IDENTITY: Identity = { paths: [], words: [] };

/** Under this length a name is replaced only as a whole word: "sam" is also in "same". */
const SHORT_WORD = 5;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Under this length one part of a name is left alone: "Max" and "Jan" are ordinary words too. The whole name is still replaced. */
const SHORTEST_PART = 4;

/** Words of an organization's name or of a shared mailbox that say nothing of whose it is. */
const ORDINARY = new Set([
  'organization', 'organisation', 'company', 'personal', 'team', 'workspace', 'info', 'admin', 'hello', 'mail', 'contact', 'office', 'support',
]);

/** Letters with a mark that Unicode does not take apart. */
const WHOLE_LETTERS: Record<string, string> = { ł: 'l', ø: 'o', đ: 'd', ħ: 'h', ı: 'i' };

const plain = (text: string) =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[łøđħı]/g, (letter) => WHOLE_LETTERS[letter]);

/** Every way a plain letter is written with an accent, by that letter. */
const ACCENTED = new Map<string, string>();
for (const [from, to] of [[0xc0, 0x24f], [0x1e00, 0x1eff]]) {
  for (let code = from; code <= to; code++) {
    const letter = String.fromCodePoint(code);
    const base = plain(letter);
    if (/^[a-z]$/.test(base)) ACCENTED.set(base, (ACCENTED.get(base) ?? '') + letter);
  }
}

/** The value in any case, with or without its accents, and with any whitespace between its words. */
function wordPattern(value: string): RegExp {
  const base = plain(value.trim());
  const word = base.split(/\s+/)
    .map((part) => [...part].map((c) => (ACCENTED.has(c) ? `[${c}${ACCENTED.get(c)}]\\p{M}*` : escaped(c))).join(''))
    .join('\\s+');
  return new RegExp(base.length < SHORT_WORD ? `(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])` : word, 'giu');
}

/** What to look for of the known words: each whole, and what stands for it alone, a part of a name or an address without its domain. */
function wordsToFind(words: Identity['words']): Identity['words'] {
  const parts = words.flatMap(({ value, as }) => {
    const at = value.indexOf('@');
    const alone = at > 0 && !/\s/.test(value) ? [value.slice(0, at), value.slice(0, at).split('+')[0]] : value.trim().split(/\s+/);
    return alone
      .filter((part) => plain(part).length >= SHORTEST_PART && !ORDINARY.has(plain(part)))
      .map((part) => ({ value: part, as }));
  });
  // The longest first: a part would leave the whole half replaced.
  return [...words, ...parts].sort((a, b) => b.value.length - a.value.length);
}

/** The CLI names a project's folder by its path with everything but letters and digits as a dash. */
const dashed = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-');

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const API_ID = /\b(msg|toolu|srvtoolu|req|org|acct|user)_[A-Za-z0-9]{12,}/g;

/**
 * What is private whoever made the recording. `as` is what the cleaner puts
 * there, and none of the patterns may match it.
 */
const PATTERNS: Array<{ what: string; pattern: RegExp; as: string }> = [
  { what: 'an email address', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, as: 'removed-email' },
  { what: 'an API key or token', pattern: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, as: 'removed-secret' },
  { what: 'an API key or token', pattern: /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|AKIA|AIza)[A-Za-z0-9_-]{12,}/g, as: 'removed-secret' },
  { what: 'an API key or token', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]*)?/g, as: 'removed-secret' },
  { what: 'an API key or token', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, as: 'removed-secret' },
  { what: 'a long hexadecimal id', pattern: /\b[0-9a-f]{40,}\b/gi, as: 'removed-id' },
  { what: 'a home folder', pattern: /(?:\/Users|(?<!\/work)\/home)\/[^/\s"'`:;,)]+/g, as: '/work/home' },
  { what: 'a home folder', pattern: /[A-Za-z]:\\+Users\\+[^\\\s"'`:;,)]+/g, as: '/work/home' },
  { what: 'a home folder', pattern: /(?:-Users|(?<!-work)-home)-[A-Za-z0-9]+/g, as: '-work-home' },
  { what: 'a temporary folder of the machine', pattern: /(?:\/private)?\/var\/folders\/[^/\s"']+\/[^/\s"']+(?:\/T\b)?/g, as: REPLAY_TMP },
  { what: 'a temporary folder of the machine', pattern: /(?:\/private)?\/tmp\/claude-\d+/g, as: REPLAY_TMP },
  { what: 'a host name', pattern: /\b[A-Za-z0-9-]+\.(?:local|lan|home\.arpa)\b(?![.\w-])/g, as: 'host' },
];

/** Fields that name an account or hold a secret, whatever is in them. */
const PRIVATE_KEY =
  /^(?:.*e_?mail.*|account.*|organi[sz]ation.*|org_?(?:id|uuid|name)|(?:.*_)?(?:access|auth|refresh|oauth|session|id)_?token|api_?key.*|.*secret.*|.*password.*|authorization|host_?name|user_?(?:id|name)|device_?id|subscription_?type)$/i;

/** The fields of `system/init` that stay: its lists name what the profile has installed. */
const INIT_KEYS: ReadonlySet<string> = new Set([
  'type', 'subtype', 'session_id', 'uuid', 'cwd', 'model', 'permissionMode', 'claude_code_version', 'mcp_servers',
]);

/** How many of the pushed slash commands stay, to show the shape. */
const COMMANDS_KEPT = 2;

/** Cuts a message or a control answer down to what a replay needs. */
function reduceMessage(message: Record<string, any>): Record<string, any> {
  if (message.type === 'system' && message.subtype === 'init') {
    const kept = Object.fromEntries(Object.entries(message).filter(([key]) => INIT_KEYS.has(key)));
    // Any other server is one the person connected.
    if (Array.isArray(kept.mcp_servers)) kept.mcp_servers = kept.mcp_servers.filter((s) => s?.name === ORBITAL_MCP_SERVER);
    return kept;
  }
  if (message.type === 'system' && message.subtype === 'commands_changed' && Array.isArray(message.commands)) {
    return { ...message, commands: message.commands.slice(0, COMMANDS_KEPT) };
  }
  if (message.type === 'rate_limit_event') {
    // How much of the plan is used is the account's business.
    const { status, rateLimitType } = message.rate_limit_info ?? {};
    return { ...message, rate_limit_info: { status, rateLimitType } };
  }
  return message;
}

function reduce(entries: Entry[]): Entry[] {
  const contextCalls = new Set(entries.flatMap((e) => (e.kind === 'call' && e.method === 'getContextUsage' ? [e.id] : [])));
  return entries.map((e) => {
    if (e.kind === 'message') return { ...e, message: reduceMessage(e.message) };
    if (e.kind === 'answer' && contextCalls.has(e.id) && e.result) {
      // The rest lists the memory files, tools and skills of the profile.
      const { totalTokens, maxTokens } = e.result as Record<string, unknown>;
      return { ...e, result: { totalTokens, maxTokens } };
    }
    return e;
  });
}

/** The field a stream delta carries its piece of text in. */
const DELTA_TEXT = ['text', 'thinking', 'partial_json'] as const;

/** One piece of a streamed block: the entry it is in and its field there. */
interface Piece {
  entry: number;
  key: (typeof DELTA_TEXT)[number];
  text: string;
}

/** Every streamed block of a file, in pieces: a path or a name can be cut in two between them. */
function streamedBlocks(entries: Entry[]): Piece[][] {
  const blocks: Piece[][] = [];
  const open = new Map<string, Piece[]>();
  entries.forEach((e, entry) => {
    if (e.kind !== 'message' || e.message.type !== 'stream_event') return;
    const { event, parent_tool_use_id: parent } = e.message;
    const at = `${parent ?? ''}:${event?.index}`;
    if (event?.type === 'content_block_start') open.delete(at);
    if (event?.type !== 'content_block_delta') return;
    const key = DELTA_TEXT.find((k) => typeof event.delta?.[k] === 'string');
    if (!key) return;
    let pieces = open.get(at);
    if (!pieces) {
      pieces = [];
      open.set(at, pieces);
      blocks.push(pieces);
    }
    pieces.push({ entry, key, text: event.delta[key] });
  });
  return blocks;
}

const joined = (pieces: Piece[]) => pieces.map((p) => p.text).join('');

/** One cleaner per scenario: an id reads the same in all of its files. */
export class Cleaner {
  private uuids = new Map<string, string>();
  private apiIds = new Map<string, string>();
  private replacements: Array<{ pattern: RegExp; as: string }>;

  constructor(identity: Identity) {
    const paths = identity.paths
      .flatMap(({ path, as }) => [{ path, as }, { path: dashed(path), as: dashed(as) }])
      // A folder before the one it is in.
      .sort((a, b) => b.path.length - a.path.length)
      .map(({ path, as }) => ({ pattern: new RegExp(`${escaped(path)}(?![A-Za-z0-9])`, 'g'), as }));
    const words = wordsToFind(identity.words)
      .map(({ value, as }) => ({ pattern: wordPattern(value), as }));
    this.replacements = [...paths, ...words, ...PATTERNS];
  }

  clean(files: Entry[][]): Entry[][] {
    return files.map((entries) => this.file(reduce(entries)));
  }

  text(text: string): string {
    // Ids first: a word of the identity inside one would leave it half replaced.
    let out = text
      .replace(UUID, (id) => (isPlaceholderUuid(id) ? id : this.stable(this.uuids, id.toLowerCase(), placeholderUuid)))
      .replace(API_ID, (id, prefix: string) => this.stable(this.apiIds, id, (n) => `${prefix}_${n}`));
    for (const { pattern, as } of this.replacements) out = out.replace(pattern, () => as);
    return out;
  }

  private stable(known: Map<string, string>, id: string, name: (n: number) => string): string {
    if (!known.has(id)) known.set(id, name(known.size + 1));
    return known.get(id)!;
  }

  private file(entries: Entry[]): Entry[] {
    const out = this.value(entries) as Entry[];
    for (const pieces of streamedBlocks(entries)) {
      const text = joined(pieces);
      const cleaned = this.text(text);
      // As many pieces as before, cut where they were cut: the Runner matches
      // a streamed block to the complete one by its whole text.
      let from = 0;
      pieces.forEach((piece, i) => {
        const last = i === pieces.length - 1;
        const cut = cleaned.slice(from, last ? undefined : from + piece.text.length);
        from += cut.length;
        (out[piece.entry] as Extract<Entry, { kind: 'message' }>).message.event.delta[piece.key] = cleaned === text ? piece.text : cut;
      });
    }
    return out;
  }

  private value(value: unknown): unknown {
    if (typeof value === 'string') return this.text(value);
    if (Array.isArray(value)) return value.map((v) => this.value(v));
    if (!value || typeof value !== 'object') return value;
    const encrypted = (value as { type?: unknown }).type === 'redacted_thinking';
    return Object.fromEntries(Object.entries(value).flatMap(([key, v]) => {
      if (PRIVATE_KEY.test(key)) return [];
      // Encrypted reasoning: unreadable, so nobody could say what is in it.
      if (typeof v === 'string' && (key === 'signature' || (encrypted && key === 'data'))) return [[key, '']];
      return [[this.text(key), this.value(v)]];
    }));
  }
}

/**
 * What still looks private, one line each, naming the file, the line and the
 * field — not the value, which would only copy it into a terminal or a CI log.
 */
export function findPrivate(files: Entry[][], identity: Identity = NO_IDENTITY): string[] {
  const known = [
    ...identity.paths.flatMap(({ path }) => [path, dashed(path)]).map((path) => ({
      what: 'a folder of the machine', pattern: new RegExp(escaped(path), 'i'),
    })),
    ...wordsToFind(identity.words).map(({ value }) => ({ what: 'a known private value', pattern: wordPattern(value) })),
  ];
  const problems: string[] = [];
  const look = (text: string, where: string) => {
    for (const { what, pattern } of [...known, ...PATTERNS]) {
      // `search` starts at the beginning whatever a global pattern remembers.
      if (text.search(pattern) >= 0) problems.push(`${where}: ${what}`);
    }
    if ((text.match(UUID) ?? []).some((id) => !isPlaceholderUuid(id))) problems.push(`${where}: an id that was not replaced`);
    if (text.search(API_ID) >= 0) problems.push(`${where}: an id that was not replaced`);
  };
  const walk = (value: unknown, where: string) => {
    if (typeof value === 'string') look(value, where);
    else if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${where}[${i}]`));
    else if (value && typeof value === 'object') {
      for (const [key, v] of Object.entries(value)) {
        look(key, `${where} (a key)`);
        if (PRIVATE_KEY.test(key)) problems.push(`${where}.${key}: a field that names an account or a secret`);
        walk(v, `${where}.${key}`);
      }
    }
  };
  files.forEach((entries, f) => {
    entries.forEach((entry, i) => walk(entry, `${f + 1}.jsonl:${i + 1} ${entry.kind}`));
    for (const pieces of streamedBlocks(entries)) {
      look(joined(pieces), `${f + 1}.jsonl:${pieces[0].entry + 1} the block streamed from here`);
    }
  });
  return [...new Set(problems)];
}
