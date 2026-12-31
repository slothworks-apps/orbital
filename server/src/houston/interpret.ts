/**
 * The model's answer checked against what it was sent, and made into a
 * proposal. Whatever it names that is not there — a number out of the list, a
 * tag, a harness, an operation — becomes a question or is refused, never a
 * step (spec § How it works).
 */
import {
  HOUSTON_MAX_STEPS, HOUSTON_VIEWS,
  type HoustonHarness, type HoustonOption, type HoustonProposal, type HoustonStep, type HoustonTarget, type HoustonView,
} from '@orbital/shared/houston';
import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import type { HoustonLists, ListedModel, ListedProject, ListedProvider, ListedSession, ListedTag } from './prompt.js';

export type InterpretDeps = {
  /** The folder a path the user gave names on this machine, `~` expanded; null when there is none. */
  folder: (path: string) => string | null;
  /** The permission mode a session starts in where neither the command nor the folder says one. */
  defaultMode: string;
  defaultModel: string | null;
  /** Everything the user wrote for this command: a path counts only when it is in here. */
  said: string;
};

type Raw = Record<string, unknown>;

/** Why an answer cannot be used; the caller asks nothing more of the model and says it failed. */
export class UnusableAnswer extends Error {}

const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Case, accents and separators apart: how a name is said is not how it is written. */
export function fold(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
}

/** The object in the reply, whatever stands around it. */
export function parseReply(reply: string): Raw {
  const from = reply.indexOf('{');
  const to = reply.lastIndexOf('}');
  if (from < 0 || to < from) throw new UnusableAnswer('no JSON object in the answer');
  let value: unknown;
  try {
    value = JSON.parse(reply.slice(from, to + 1));
  } catch {
    throw new UnusableAnswer('the answer is not JSON');
  }
  if (!isRaw(value)) throw new UnusableAnswer('the answer is not an object');
  return value;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** The listed tag a name was most likely meant as; null when none comes close. */
export function closestTag(name: string, tags: readonly ListedTag[]): ListedTag | null {
  const wanted = fold(name);
  let best: { tag: ListedTag; score: number } | null = null;
  for (const tag of tags) {
    const has = fold(tag.name);
    if (!has) continue;
    // A short name inside a long word is chance; from three letters on, one name holding the other is not.
    const within = Math.min(has.length, wanted.length) >= 3 && (has.includes(wanted) || wanted.includes(has));
    const score = within ? 0 : editDistance(wanted, has) / Math.max(wanted.length, has.length);
    if (score <= 0.4 && (best === null || score < best.score)) best = { tag, score };
  }
  return best?.tag ?? null;
}

const NEGATIONS = new Set(['no', 'not', 'don', 'dont', 'never', 'without', 'ne', 'nic', 'nikdy', 'bez']);
const wordsOf = (text: string) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Whether two words are one, misheard or in another form. A number is only itself, and a Czech `ne-` changes the sense. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/\d/.test(a + b) || a.startsWith('ne') !== b.startsWith('ne')) return false;
  const short = Math.min(a.length, b.length);
  let shared = 0;
  while (shared < short && a[shared] === b[shared]) shared++;
  return shared >= Math.max(3, Math.ceil(short * 0.6)) || editDistance(a, b) / Math.max(a.length, b.length) <= 0.4;
}

/**
 * Whether a message or a first prompt is the user's own words: at most one
 * word in five may be new, and no negation comes or goes. What is not waits
 * for a click, so a title that reads like an order cannot put words into a
 * session on its own.
 */
export function inTheirWords(text: string, said: string): boolean {
  const theirs = wordsOf(said);
  const words = wordsOf(text);
  const negated = (list: string[]) => [...new Set(list.filter((w) => NEGATIONS.has(w)))].sort().join(' ');
  if (words.length > 0 && negated(words) !== negated(theirs)) return false;
  const weighed = words.filter((w) => w.length >= 3 || /\d/.test(w));
  return weighed.filter((w) => !theirs.some((t) => sameWord(w, t))).length <= Math.floor(weighed.length / 5);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const question = (text: string, why?: string, extra?: { options?: HoustonOption[]; expects?: 'project' }): HoustonProposal => ({
  kind: 'question', question: text, ...(why ? { why } : {}), options: extra?.options ?? [], ...(extra?.expects ? { expects: extra.expects } : {}),
});

/** A question the steps cannot go past; thrown out of the reading of a list. */
class Ask extends Error {
  constructor(readonly proposal: HoustonProposal) {
    super('ask');
  }
}

/** A step read so far: `tagName` is a tag that does not exist, asked about once the list is whole. */
type Read = {
  step: HoustonStep;
  tagName?: string;
  /** Of a start: the same one on the model a later step names for it. */
  withModel?: (said: unknown) => HoustonStep;
};

const ID = (index: number) => `s${index + 1}`;

export function interpret(raw: Raw, lists: HoustonLists, deps: InterpretDeps): HoustonProposal {
  if (raw.none === true) return { kind: 'none' };
  if (typeof raw.missing === 'string') return missing(raw.missing, textOf(raw.name));
  if (Array.isArray(raw.steps)) return proposeSteps(raw.steps, lists, deps);
  if ('unclear' in raw || Array.isArray(raw.options)) {
    const options = (Array.isArray(raw.options) ? raw.options : []).slice(0, 4).flatMap((option): HoustonOption[] => {
      if (!isRaw(option) || !Array.isArray(option.steps) || !textOf(option.label)) return [];
      // One option that names something unknown costs that option, not the question.
      let then: HoustonProposal;
      try {
        // Picking it settles what was unclear; words nobody said stay unsaid.
        then = proposeSteps(option.steps, lists, deps, true);
      } catch (err) {
        if (err instanceof UnusableAnswer) return [];
        throw err;
      }
      if (then.kind === 'none') return [];
      const sub = textOf(option.sub);
      return [{ label: textOf(option.label), ...(sub ? { sub } : {}), then }];
    });
    return question(textOf(raw.unclear) || 'What should Orbital do?', undefined, { options });
  }
  throw new UnusableAnswer('the answer is none of the shapes asked for');
}

function missing(what: string, name: string): HoustonProposal {
  const named = name ? ` called “${name}”` : ' like that';
  if (what === 'project') {
    return question(`There is no project${named}.`, 'Which one is it? A part of the name is enough, or a folder path.', { expects: 'project' });
  }
  if (what === 'harness') return question(`There is no harness${named}.`, 'Which one is it?');
  return question(`There is no session${named}.`, 'Which one is it? A part of its title is enough.');
}

function proposeSteps(raw: readonly unknown[], lists: HoustonLists, deps: InterpretDeps, settled = false): HoustonProposal {
  if (raw.length === 0) return { kind: 'none' };
  if (raw.length > HOUSTON_MAX_STEPS) {
    return question(`That is ${raw.length} steps, and one command can hold ${HOUSTON_MAX_STEPS}.`, 'Say it in parts.');
  }
  let read: Read[];
  let clear = true;
  try {
    read = [];
    for (const [index, entry] of raw.entries()) {
      if (!isRaw(entry)) throw new UnusableAnswer('a step is not an object');
      const one = readStep(entry, index, read, lists, deps);
      if (one.unsaid || (one.guessed && !settled)) clear = false;
      read.push(one);
    }
    read = folded(read);
  } catch (err) {
    if (err instanceof Ask) return err.proposal;
    throw err;
  }
  return settleTags(read, lists, clear);
}

/**
 * A tag or a harness for a session the same list starts goes into the start
 * itself: "start a session in relay and tag it infra" is one step.
 */
function folded(read: readonly Read[]): Read[] {
  const out: Read[] = [];
  for (const one of read) {
    const { step } = one;
    const startedBy = 'session' in step && 'startedBy' in step.session ? step.session.startedBy : null;
    const at = startedBy === null ? -1 : out.findIndex((r) => r.step.id === startedBy);
    const start = out[at]?.step;
    if (start?.op === 'start_session') {
      if (step.op === 'tag_session' && start.tagId === null && out[at].tagName === undefined) {
        out[at] = { ...out[at], step: { ...start, tagId: step.tagId }, ...(one.tagName !== undefined ? { tagName: one.tagName } : {}) };
        continue;
      }
      if (step.op === 'attach_harness' && start.harness === null) {
        out[at] = { ...out[at], step: { ...start, harness: step.harness } };
        continue;
      }
      if (step.op === 'set_model' && !start.modelSaid) {
        const on = out[at].withModel?.(step.model);
        if (on?.op === 'start_session') {
          out[at] = { ...out[at], step: { ...on, tagId: start.tagId, harness: start.harness } };
          continue;
        }
      }
    }
    out.push(one);
  }
  return out;
}

/**
 * Asks about a tag that does not exist, once per name, before the list is
 * shown: a misheard word must not become a tag. Each option holds the whole
 * list, so a second unknown name is asked about after the first.
 */
function settleTags(read: readonly Read[], lists: HoustonLists, clear: boolean): HoustonProposal {
  const unknown = read.find((r) => r.tagName !== undefined)?.tagName;
  if (unknown === undefined) return { kind: 'steps', steps: read.map((r) => r.step), clear };
  const is = (r: Read) => r.tagName !== undefined && fold(r.tagName) === fold(unknown);
  const known = (change: (step: HoustonStep) => HoustonStep) => read.map((r) => (is(r) ? { step: change(r.step) } : r));
  const options: HoustonOption[] = [];
  const close = closestTag(unknown, lists.tags);
  const on = (n: number) => (n === 0 ? 'on no session yet' : `on ${plural(n, 'session')}`);
  if (close) {
    options.push({
      label: `Use ${close.name}`, sub: `The closest one, ${on(close.sessions)}`,
      then: settleTags(known((step) => withTag(step, close.id)), lists, clear),
    });
  }
  const make: HoustonStep = { id: 'tag:' + fold(unknown), op: 'create_tag', name: unknown };
  options.push({
    label: `Create the tag ${unknown}`, sub: 'It gets the next free colour',
    then: settleTags([{ step: make }, ...known((step) => ({ ...withTag(step, null), tagFrom: make.id }))], lists, clear),
  });
  // Without the tag, a step that only sets it has nothing left to do.
  const without = read.flatMap((r) => (is(r) ? (r.step.op === 'tag_session' ? [] : [{ step: withTag(r.step, null) }]) : [r]));
  if (without.length > 0) options.push({ label: 'Go on without a tag', then: settleTags(without, lists, clear) });
  return question(`There is no tag called “${unknown}”.`, undefined, { options });
}

const withTag = (step: HoustonStep, tagId: number | null): HoustonStep =>
  step.op === 'tag_session' || step.op === 'start_session' ? { ...step, tagId } : step;

function readStep(raw: Raw, index: number, before: readonly Read[], lists: HoustonLists, deps: InterpretDeps): Read & { guessed?: boolean; unsaid?: boolean } {
  const id = ID(index);
  const op = textOf(raw.op);
  const session = (): { target: HoustonTarget; listed: ListedSession | null; guessed: boolean } => sessionOf(raw.session, before, lists);
  /** The session of a step that drives it: one another program holds cannot be driven from here. */
  const driven = () => {
    const found = session();
    if (found.listed?.readOnly) {
      throw new Ask(question(`${titleOf(found.listed)} runs in a terminal.`, 'Orbital only shows it. Take it over first, or do it in the terminal.'));
    }
    return found;
  };
  switch (op) {
    case 'start_session': {
      if (!lists.canStart) throw new Ask(question('Starting sessions is not allowed for this device.', 'It is one of the device’s permissions, in Settings → Devices.'));
      const { project, guessed } = projectOf(raw.project, lists, deps);
      const tag = tagOf(raw.tag, lists);
      const prompt = textOf(raw.prompt);
      const harness = raw.harness ? harnessOf(raw, lists, project) : null;
      const withModel = (said: unknown): HoustonStep => ({
        id, op, cwd: project.cwd,
        ...(project.machine ? { machine: project.machine } : {}),
        prompt,
        ...runsOn(raw, said, project, lists, deps),
        tagId: tag.id,
        harness,
      });
      return {
        step: withModel(raw.model),
        withModel,
        ...(tag.name !== undefined ? { tagName: tag.name } : {}),
        guessed,
        unsaid: !inTheirWords(prompt, deps.said),
      };
    }
    case 'open_session': {
      const { target, guessed } = session();
      return { step: { id, op, session: target }, guessed };
    }
    case 'send_message': {
      const { target, guessed } = driven();
      const text = textOf(raw.text);
      if (!text) throw new Ask(question('What should the message say?'));
      return { step: { id, op, session: target, text }, guessed, unsaid: !inTheirWords(text, deps.said) };
    }
    case 'rename_session': {
      const title = textOf(raw.title) || textOf(raw.name);
      const { target } = session();
      if (!title) throw new Ask(question('What should it be called?'));
      return { step: { id, op, session: target, title } };
    }
    case 'pin_session':
      return { step: { id, op, session: session().target, pinned: raw.pinned !== false } };
    case 'set_model': {
      const { target, listed } = driven();
      // One the list starts takes any provider's; one that exists stays on its own.
      const model = modelOf(raw.model, lists, listed ? (listed.provider ?? DEFAULT_PROVIDER) : null);
      return { step: { id, op, session: target, model: model.value } };
    }
    case 'tag_session': {
      const tag = tagOf(raw.tag, lists);
      return { step: { id, op, session: session().target, tagId: tag.id }, ...(tag.name !== undefined ? { tagName: tag.name } : {}) };
    }
    case 'attach_harness': {
      const { target, listed, guessed } = driven();
      const start = 'startedBy' in target ? before.find((r) => r.step.id === target.startedBy)?.step : null;
      const where = listed ?? (start?.op === 'start_session' ? start : { cwd: '' });
      return { step: { id, op, session: target, harness: harnessOf(raw, lists, where) }, guessed };
    }
    case 'interrupt_session':
    case 'end_session':
      return { step: { id, op, session: driven().target } };
    case 'create_tag': {
      const name = textOf(raw.tag) || textOf(raw.name);
      if (!name) throw new Ask(question('What should the tag be called?'));
      const there = lists.tags.find((t) => fold(t.name) === fold(name));
      if (there) throw new Ask(question(`The tag ${there.name} already exists.`, 'Nothing was changed.'));
      return { step: { id, op, name } };
    }
    case 'delete_tag': {
      const name = textOf(raw.tag) || textOf(raw.name);
      const tag = lists.tags.find((t) => fold(t.name) === fold(name));
      if (!tag) throw new Ask(question(`There is no tag called “${name}”.`, 'Which one is it?'));
      return { step: { id, op, tagId: tag.id, name: tag.name } };
    }
    case 'open_view': {
      const view = textOf(raw.view) as HoustonView;
      if (!HOUSTON_VIEWS.includes(view)) throw new UnusableAnswer(`no view called ${view}`);
      return { step: { id, op, view } };
    }
    default:
      throw new UnusableAnswer(`no operation called ${op}`);
  }
}

const titleOf = (session: ListedSession) => (session.untitled || !session.title ? 'That session' : session.title);

function numbered(value: unknown, letter: 'P' | 'S', length: number): number | null {
  const match = new RegExp(`^${letter}(\\d+)$`, 'i').exec(textOf(value));
  const index = match ? Number(match[1]) : -1;
  return index >= 0 && index < length ? index : null;
}

function sessionOf(value: unknown, before: readonly Read[], lists: HoustonLists) {
  const said = textOf(value);
  const started = /^\$(\d+)$/.exec(said);
  if (started) {
    const step = before[Number(started[1]) - 1]?.step;
    if (step?.op !== 'start_session') throw new UnusableAnswer(`${said} is no session this list starts`);
    return { target: { startedBy: step.id } as HoustonTarget, listed: null, guessed: false };
  }
  const index = said === 'current' ? lists.current : (numbered(said, 'S', lists.sessions.length) ?? -1);
  const listed = lists.sessions[index];
  if (!listed) {
    if (said === 'current') throw new Ask(question('No session is open.', 'Which one do you mean?'));
    throw new UnusableAnswer(`${said} is not in the list of sessions`);
  }
  const { id, title, cwd, machine } = listed;
  // Two sessions of one name: which was meant is a guess, unless it is the open one.
  const guessed = said !== 'current' && index !== lists.current && lists.sessions.some((s) => s !== listed && !s.untitled && fold(s.title) === fold(title));
  return { target: { id, title, cwd, ...(machine ? { machine } : {}) } as HoustonTarget, listed, guessed };
}

/** Ways a folder is written on Windows, which the server inside WSL knows by another path. */
const WINDOWS_PATH = /^(?:[a-z]:[\\/]|\\\\)/i;

const baseOf = (cwd: string) => fold(cwd.replace(/\/+$/, '').split('/').pop() ?? '');

function projectOf(value: unknown, lists: HoustonLists, deps: InterpretDeps): { project: ListedProject; guessed: boolean } {
  const index = numbered(value, 'P', lists.projects.length);
  if (index !== null) {
    const project = lists.projects[index];
    const twin = lists.projects.some((p) => p !== project && baseOf(p.cwd) === baseOf(project.cwd));
    return { project, guessed: twin };
  }
  const path = textOf(value);
  const which = 'Which one is it? A part of a project’s name is enough, or a folder path.';
  if (WINDOWS_PATH.test(path)) {
    throw new Ask(question('That is a Windows path.', 'Orbital runs in Linux here. A part of the project’s name is enough, or the folder’s path in Linux.', { expects: 'project' }));
  }
  if (/^[~/]/.test(path)) {
    // Only a folder the user named: a path the model made up would start a session anywhere.
    if (!deps.said.includes(path)) throw new Ask(question('It isn’t clear which folder that is.', which, { expects: 'project' }));
    const cwd = deps.folder(path);
    if (cwd === null) throw new Ask(question(`There is no folder ${path}.`, which, { expects: 'project' }));
    return { project: lists.projects.find((p) => !p.machine && p.cwd === cwd) ?? { cwd }, guessed: false };
  }
  throw new UnusableAnswer(`${path} is not in the list of projects`);
}

const NOTHING_USED = { model: null, effort: null, permissionMode: null };

/**
 * The provider, model, effort and permission mode of a start. They belong
 * together: what the command names decides the provider, and everything it
 * does not name is that provider's own in this folder.
 */
function runsOn(raw: Raw, saidModel: unknown, project: ListedProject, lists: HoustonLists, deps: InterpretDeps) {
  const mode = textOf(raw.permissionMode);
  const named = textOf(raw.provider) ? providerOf(textOf(raw.provider), lists).id : null;
  const model = textOf(saidModel) ? modelOf(saidModel, lists, named) : null;
  const usualOn = (id: string | null) => project.usual?.(id ?? undefined) ?? { ...NOTHING_USED, ...(id === null || id === DEFAULT_PROVIDER ? {} : { provider: id }) };
  let provider = named ?? (model ? (model.provider ?? DEFAULT_PROVIDER) : (usualOn(null).provider ?? DEFAULT_PROVIDER));
  const has = (id: string) => lists.providers.find((p) => p.id === id)?.modes.includes(mode) === true;
  if (mode && !has(provider)) {
    const other = named || model ? undefined : lists.providers.find((p) => has(p.id));
    if (!other) {
      const own = lists.providers.find((p) => p.id === provider);
      throw new Ask(question(`${own?.name ?? provider} has no permission mode called “${mode}”.`, own ? `There are ${own.modes.join(', ')}.` : undefined));
    }
    provider = other.id;
  }
  const usual = usualOn(provider);
  const claudes = provider === DEFAULT_PROVIDER;
  return {
    ...(claudes ? {} : { provider }),
    model: model?.value ?? usual.model ?? (claudes ? deps.defaultModel : null),
    // An effort goes with the model it was chosen for.
    ...(!model && usual.model && usual.effort ? { effort: usual.effort } : {}),
    permissionMode: mode || (usual.permissionMode ?? (claudes ? deps.defaultMode : null)),
    ...(mode ? { modeSaid: true } : {}),
    ...(model ? { modelSaid: true } : {}),
    ...(named ? { providerSaid: true } : {}),
  };
}

function providerOf(said: string, lists: HoustonLists): ListedProvider {
  const wanted = fold(said);
  const found = lists.providers.find((p) => fold(p.id) === wanted || fold(p.name) === wanted)
    ?? lists.providers.find((p) => wanted.startsWith(fold(p.id)) || fold(p.name).startsWith(wanted));
  if (!found) throw new Ask(question(`No session can start on “${said}” now.`, `It can on ${lists.providers.map((p) => p.name).join(', ')}.`));
  return found;
}

/** A model by its value or its name, among one provider's; with `of` null among all, Claude's first. */
function modelOf(value: unknown, lists: HoustonLists, of: string | null): ListedModel {
  const said = fold(textOf(value));
  const models = of === null ? lists.models : lists.models.filter((m) => (m.provider ?? DEFAULT_PROVIDER) === of);
  const model = models.find((m) => fold(m.value) === said)
    ?? models.find((m) => fold(m.name) === said)
    ?? models.find((m) => said !== '' && fold(m.name).startsWith(said));
  if (model) return model;
  const provider = of === null || of === DEFAULT_PROVIDER ? '' : `${lists.providers.find((p) => p.id === of)?.name ?? of} has `;
  throw new Ask(question(
    provider ? `${provider}no model called “${textOf(value)}”.` : `There is no model called “${textOf(value)}”.`,
    models.length > 0 ? `There ${models.length === 1 ? 'is' : 'are'} ${models.map((m) => m.name).join(', ')}.` : undefined,
  ));
}

/** `id` of a listed tag; `name` of one that does not exist; neither when none was said. */
function tagOf(value: unknown, lists: HoustonLists): { id: number | null; name?: string } {
  const said = textOf(value);
  if (!said) return { id: null };
  const tag = lists.tags.find((t) => fold(t.name) === fold(said));
  return tag ? { id: tag.id } : { id: null, name: said };
}

function harnessOf(raw: Raw, lists: HoustonLists, { cwd, machine }: Pick<ListedProject, 'cwd' | 'machine'>): HoustonHarness {
  const said = textOf(raw.harness);
  // The ids are this device's: on another one they would name some other template.
  if (machine) throw new Ask(question(`Harnesses on ${machine.name} can’t be picked from here.`, 'Say it without the harness, and choose one in the form or in the session.'));
  const inside = (root: string | null) => root === null || cwd === root || cwd.startsWith(`${root}/`);
  const named = lists.harnesses.filter((h) => fold(h.name) === fold(said));
  // A project's own template goes before a global one of the same name, as in New session's list.
  const harness = named.find((h) => h.root !== null && inside(h.root)) ?? named.find((h) => inside(h.root));
  if (!harness) {
    if (named.length > 0) throw new Ask(question(`The harness ${named[0].name} belongs to another project.`, 'Which one should it be?'));
    throw new Ask(missing('harness', said));
  }
  const given = isRaw(raw.inputs) ? raw.inputs : {};
  const inputs: Record<string, string> = {};
  for (const input of harness.inputs) {
    const value = given[input.key];
    const text = typeof value === 'number' ? String(value) : textOf(value);
    if (text) inputs[input.key] = text;
    else if (input.required) throw new Ask(question(`${harness.name} needs “${input.label}”.`, 'What should it be?'));
  }
  return { templateId: harness.id, name: harness.name, inputs };
}
