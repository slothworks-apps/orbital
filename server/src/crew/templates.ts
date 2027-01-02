/** Crew templates, and what a role is checked for wherever it comes from (spec 2026-12-29-crew-design § Templates and the editor). */

import { isMemberWindow } from '@orbital/shared/autoCompact';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { eq, isNull, or } from 'drizzle-orm';
import {
  CREW_LIMIT_MAX, CREW_NAME_MAX, CREW_ROLES_MAX, CREW_TEXT_MAX,
  type CrewAgentFile, type CrewRole, type CrewScope, type CrewTemplate, type CrewTemplateBody,
} from '@orbital/shared/crew';
import { parseFrontmatter, stripFrontmatter } from '../commands/catalog.js';
import type { OrbitalDb } from '../db/database.js';
import { crewTemplates } from '../db/schema.js';
import { isWithin } from '../files/preview.js';
import { canonicalProjectRoot, projectName, projectOf } from '../harness/project.js';
import { normalTerritory } from './territory.js';

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const no = (error: string): { ok: false; error: string } => ({ ok: false, error });
const textOf = (raw: unknown, max: number): string | null =>
  raw === undefined || raw === null ? '' : typeof raw === 'string' && raw.length <= max ? raw.trim() : null;

/** One role from outside: a request's or an agent's. */
export function checkRole(raw: unknown): Checked<CrewRole> {
  if (typeof raw !== 'object' || raw === null) return no('a role must be an object');
  const r = raw as Record<string, unknown>;
  const name = textOf(r.name, CREW_NAME_MAX)?.replace(/\s+/g, ' ');
  if (!name) return no(`every role needs a name of at most ${CREW_NAME_MAX} characters`);
  const instructions = textOf(r.instructions, CREW_TEXT_MAX);
  if (instructions === null) return no(`the instructions of ${name} are too long`);
  if (r.access !== 'write' && r.access !== 'read') return no(`access of ${name} must be write or read`);
  if (r.place !== undefined && r.place !== 'shared' && r.place !== 'own') return no(`place of ${name} must be shared or own`);
  const [model, mode] = [textOf(r.model, 200), textOf(r.mode, 60)];
  if (model === null || mode === null) return no(`the model or mode of ${name} is not valid`);
  const provider = textOf(r.provider, 60);
  if (provider === null) return no(`the agent of ${name} is not valid`);
  const patterns = r.territory ?? [];
  if (!Array.isArray(patterns) || patterns.length > 50 || !patterns.every((p) => typeof p === 'string')) return no(`the territory of ${name} must be a list of paths`);
  const territory = normalTerritory(patterns.filter((p) => p.trim() !== ''));
  if (!territory.ok) return no(`the territory of ${name} must hold paths inside the worktree, relative to its root: ${territory.pattern}`);
  return {
    ok: true,
    value: {
      id: typeof r.id === 'string' && r.id !== '' && r.id.length <= 64 ? r.id : randomUUID(),
      name, instructions, ...(provider ? { provider } : {}), model: model || null, access: r.access, mode: r.access === 'read' ? null : mode || null,
      place: r.place === 'own' ? 'own' : 'shared', territory: r.access === 'read' ? [] : territory.territory,
      startsMembers: r.startsMembers !== false,
    },
  };
}

export function checkRoles(raw: unknown, min = 1): Checked<CrewRole[]> {
  if (!Array.isArray(raw) || raw.length < min) return no('a crew needs at least one role');
  if (raw.length > CREW_ROLES_MAX) return no(`a crew has at most ${CREW_ROLES_MAX} roles`);
  const roles: CrewRole[] = [];
  for (const one of raw) {
    const role = checkRole(one);
    if (!role.ok) return role;
    if (roles.some((r) => r.name.toLowerCase() === role.value.name.toLowerCase())) return no(`two roles are called ${role.value.name}`);
    roles.push(role.value);
  }
  return { ok: true, value: roles };
}

export function checkLimit(raw: unknown): Checked<number> {
  return Number.isInteger(raw) && (raw as number) >= 1 && (raw as number) <= CREW_LIMIT_MAX
    ? { ok: true, value: raw as number } : no(`the most members must be a number from 1 to ${CREW_LIMIT_MAX}`);
}

/** Undefined when it is not named: what there is stays. */
export function checkMemberWindow(raw: unknown): Checked<string | undefined> {
  return raw === undefined || isMemberWindow(raw) ? { ok: true, value: raw } : no('memberWindow must be "full" or a number of tokens');
}

function checkTemplate(raw: unknown): Checked<CrewTemplateBody> {
  const t = (raw ?? {}) as Record<string, unknown>;
  const name = textOf(t.name, CREW_NAME_MAX);
  if (!name) return no('name is required');
  const [description, leadInstructions] = [textOf(t.description, 1000), textOf(t.leadInstructions, CREW_TEXT_MAX)];
  if (description === null || leadInstructions === null) return no('the description or the lead\'s instructions are too long');
  const limit = checkLimit(t.limit);
  if (!limit.ok) return limit;
  const roles = checkRoles(t.roles);
  if (!roles.ok) return roles;
  const memberWindow = checkMemberWindow(t.memberWindow);
  if (!memberWindow.ok) return memberWindow;
  return { ok: true, value: { name, description, leadInstructions, limit: limit.value, roles: roles.value, ...(memberWindow.value ? { memberWindow: memberWindow.value } : {}) } };
}

function rootOf(scope: unknown): Checked<string | null> {
  const s = scope as { kind?: unknown; root?: unknown } | null | undefined;
  if (s === undefined || s === null || s.kind === 'global') return { ok: true, value: null };
  return s.kind === 'project' && typeof s.root === 'string' && s.root.startsWith('/')
    ? { ok: true, value: canonicalProjectRoot(s.root) }
    : no('scope must be { kind: "global" } or { kind: "project", root: <absolute path> }');
}

export class CrewTemplates {
  constructor(private readonly db: OrbitalDb, private readonly now: () => number = Date.now) {}

  /** Every template, or what a directory is offered: its project's first, then the global ones. */
  list(cwd?: string): CrewTemplate[] {
    const root = cwd === undefined ? null : canonicalProjectRoot(cwd);
    const rows = this.db.select().from(crewTemplates)
      .where(root === null ? undefined : or(isNull(crewTemplates.scopeRoot), eq(crewTemplates.scopeRoot, root)))
      .orderBy(crewTemplates.name).all().map(toTemplate);
    return [...rows.filter((t) => t.scope.kind === 'project'), ...rows.filter((t) => t.scope.kind === 'global')];
  }

  get(id: number): CrewTemplate | null {
    const row = this.db.select().from(crewTemplates).where(eq(crewTemplates.id, id)).get();
    return row ? toTemplate(row) : null;
  }

  create(raw: unknown): Checked<CrewTemplate> {
    const body = checkTemplate(raw);
    if (!body.ok) return body;
    const root = rootOf((raw as { scope?: unknown }).scope);
    if (!root.ok) return root;
    const at = this.now();
    return { ok: true, value: toTemplate(this.db.insert(crewTemplates).values({ ...body.value, scopeRoot: root.value, createdAt: at, updatedAt: at }).returning().get()) };
  }

  /** Null when there is none of that id. */
  update(id: number, raw: unknown): Checked<CrewTemplate> | null {
    if (!this.get(id)) return null;
    const body = checkTemplate(raw);
    if (!body.ok) return body;
    const { scope } = raw as { scope?: unknown };
    const root = rootOf(scope);
    if (!root.ok) return root;
    return {
      ok: true,
      value: toTemplate(this.db.update(crewTemplates)
        .set({ ...body.value, ...(scope === undefined ? {} : { scopeRoot: root.value }), updatedAt: this.now() })
        .where(eq(crewTemplates.id, id)).returning().get()),
    };
  }

  remove(id: number): boolean {
    return this.db.delete(crewTemplates).where(eq(crewTemplates.id, id)).run().changes > 0;
  }
}

function toTemplate(row: typeof crewTemplates.$inferSelect): CrewTemplate {
  const scope: CrewScope = row.scopeRoot === null ? { kind: 'global' } : { kind: 'project', root: row.scopeRoot, name: projectName(row.scopeRoot) };
  return {
    id: row.id, name: row.name, description: row.description, leadInstructions: row.leadInstructions,
    limit: row.limit, roles: row.roles, memberWindow: row.memberWindow, scope, updatedAt: row.updatedAt,
  };
}

/** The agent files a role can be started from: the project's, then the profile's own. */
export function agentFiles(claudeDir: string, cwd: string | null): CrewAgentFile[] {
  const project = cwd ? projectOf(cwd) : null;
  return [
    ...(project ? agentsIn(join(project.root, '.claude', 'agents'), project) : []),
    ...agentsIn(join(claudeDir, 'agents'), null),
  ];
}

/** The largest agent file read: what a role may hold is far less. */
const AGENT_FILE_MAX = 256 * 1024;

/** The file's text, or null. A project came from somebody else, so a link in it leads nowhere outside it. */
function agentText(path: string, root: string | null): string | null {
  try {
    const real = realpathSync(path);
    if (root !== null && !isWithin(real, realpathSync(root))) return null;
    const found = statSync(real);
    return found.isFile() && found.size <= AGENT_FILE_MAX ? readFileSync(real, 'utf8') : null;
  } catch {
    return null;
  }
}

function agentsIn(dir: string, project: { root: string; name: string } | null): CrewAgentFile[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.md')).sort();
  } catch {
    return [];
  }
  return names.flatMap((file) => {
    const text = agentText(join(dir, file), project?.root ?? null);
    if (text === null) return [];
    const { name, description, model } = parseFrontmatter(text);
    const path = join(dir, file);
    return [{
      name: (name || file.slice(0, -3)).slice(0, CREW_NAME_MAX), description: (description ?? '').slice(0, 1000),
      instructions: stripFrontmatter(text).trim().slice(0, CREW_TEXT_MAX),
      model: model && model !== 'inherit' ? model : null,
      path: path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path, project: project?.name ?? null,
    }];
  });
}

const role = (more: Partial<CrewRole> & Pick<CrewRole, 'id' | 'name' | 'instructions' | 'access'>): CrewRole => ({
  model: null, mode: more.access === 'write' ? 'acceptEdits' : null, place: 'shared', territory: [], startsMembers: false, ...more,
});

/** Offered while there is no template yet; what is picked becomes one of the user's own. */
export const EXAMPLE_TEMPLATES: readonly CrewTemplateBody[] = [
  {
    name: 'Large feature',
    description: 'Design, implementation and review of one feature that is too large for a single session.',
    leadInstructions: 'Settle what is to be built before you hand out the first assignment. Split the work so that each part can be finished and checked on its own. Have every finished part reviewed before you build on it, and bring the results together yourself.',
    limit: 10,
    roles: [
      role({
        id: 'developer', name: 'Developer', access: 'write', place: 'own', startsMembers: true,
        instructions: 'Implement what the assignment asks for and nothing beyond it. Follow the conventions of the code around it. Run the checks that cover your change before you report, and commit your work to your branch.',
      }),
      role({
        id: 'designer', name: 'Designer', access: 'write',
        instructions: 'Work out how the part you were given should look and behave: its states, texts and edge cases. Write it down in the files your assignment names, so that a developer can build it without asking.',
      }),
      role({
        id: 'reviewer', name: 'Reviewer', access: 'read',
        instructions: 'Read the change you were given against its assignment. Report what is wrong with the file and the line, the most serious first, and say plainly when there is nothing. Do not fix anything.',
      }),
    ],
  },
  {
    name: 'Brainstorming',
    description: 'Several views of one question. Nobody writes any files.',
    leadInstructions: 'You moderate. Give each member the question and what the others came up with so far, for they do not see each other\'s work. Go in rounds, stop once a round brings nothing new, and sum up what is worth pursuing and why.',
    limit: 5,
    roles: [
      role({ id: 'idea-writer', name: 'Idea writer', access: 'read', instructions: 'Come up with ideas that differ from each other and from those you were given. One paragraph each: what it is, who it helps, what it costs.' }),
      role({ id: 'critic', name: 'Critic', access: 'read', instructions: 'Find what is weak in each idea you were given and say what would make it work. Name the strongest one, and why.' }),
    ],
  },
];
