/**
 * The groups of sessions (spec 2026-12-29-galaxy-design): the `galaxies`
 * table and `sessions.galaxy_id`.
 *
 * A session keeps its group when it ends. A group is only what its sessions
 * that have not ended make of it, so an ended session is out of it, a group
 * left with one stands for nothing, and an Undo puts everything back without
 * anything having been remembered for it.
 */

import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { eq, inArray, notExists, sql } from 'drizzle-orm';
import {
  GALAXIES_ENABLED_KEY, GALAXY_MIN_SESSIONS, GALAXY_NAME_MAX, GROUP_SPAWNED_KEY, type SessionGalaxy,
} from '@orbital/shared/galaxies';
import type { OrbitalDb } from '../db/database.js';
import { galaxies, sessionColumns, sessions } from '../db/schema.js';
import type { SessionRow } from '../types.js';

/** What a suggested name is read from. */
export interface NamedMember {
  title: string;
  cwd: string;
  /** The branch it works on, null when it is the default one, none, or a detached HEAD. */
  branch: string | null;
}

/** A name as it is kept: one line, trimmed, not longer than allowed. Empty for nothing. */
export function galaxyName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, GALAXY_NAME_MAX).trim();
}

/**
 * The first name of a group made by hand: the branch its sessions share,
 * else the first of them that has a title, else the folder. The folder is
 * last because the sessions of one repository all share it.
 */
export function suggestGalaxyName(members: NamedMember[]): string {
  const branch = members[0]?.branch;
  if (branch && members.every((m) => m.branch === branch)) {
    const last = galaxyName(branch.split('/').pop() ?? '');
    if (last) return last;
  }
  const title = members.map((m) => galaxyName(m.title)).find(Boolean);
  return title ?? (galaxyName(basename(members[0]?.cwd ?? '')) || 'Group');
}

export interface GalaxyDeps {
  db: OrbitalDb;
  setting: (key: string) => string | undefined | null;
  /** Whether a session stands on the map: not ended, and of a provider and a profile that are shown. */
  isOpen: (row: SessionRow) => boolean;
  branchOf: (row: SessionRow) => string | null;
}

export class GalaxyService {
  constructor(private readonly deps: GalaxyDeps) {}

  /** The sessions of a group, ended ones included, oldest first. */
  members(id: string): SessionRow[] {
    return this.deps.db.select(sessionColumns).from(sessions).where(eq(sessions.galaxyId, id))
      .orderBy(sessions.firstAt, sessions.id).all();
  }

  /** Those of them that stand on the map: what the user sees of the group, and all that is done to it. */
  open(id: string): SessionRow[] {
    return this.members(id).filter((row) => this.deps.isOpen(row));
  }

  exists(id: string): boolean {
    return this.deps.db.select({ id: galaxies.id }).from(galaxies).where(eq(galaxies.id, id)).get() !== undefined;
  }

  /** The sessions of `ids` that are there; null when one is not. */
  private rows(ids: string[]): SessionRow[] | null {
    const rows = this.deps.db.select(sessionColumns).from(sessions).where(inArray(sessions.id, ids)).all() as SessionRow[];
    if (rows.length !== ids.length) return null;
    return ids.map((id) => rows.find((r) => r.id === id)!);
  }

  /** Makes a group of the sessions, taking each out of the one it was in. Null when they are too few or one is unknown. */
  create(ids: string[], name?: string): SessionGalaxy | null {
    const unique = [...new Set(ids)];
    const rows = unique.length < GALAXY_MIN_SESSIONS ? null : this.rows(unique);
    if (!rows) return null;
    const galaxy = {
      id: randomUUID(),
      name: galaxyName(name ?? '')
        || suggestGalaxyName(rows.map((r) => ({ title: r.title, cwd: r.cwd, branch: this.deps.branchOf(r) }))),
    };
    this.deps.db.transaction((tx) => {
      tx.insert(galaxies).values({ ...galaxy, createdAt: Date.now() }).run();
      tx.update(sessions).set({ galaxyId: galaxy.id, ungroupedAt: null }).where(inArray(sessions.id, unique)).run();
    });
    this.prune();
    return galaxy;
  }

  /** Adds sessions to a group, out of whichever they were in. False when the group or one of them is unknown. */
  add(id: string, ids: string[]): boolean {
    const unique = [...new Set(ids)];
    if (unique.length === 0 || !this.exists(id) || !this.rows(unique)) return false;
    this.deps.db.update(sessions).set({ galaxyId: id, ungroupedAt: null }).where(inArray(sessions.id, unique)).run();
    this.prune();
    return true;
  }

  /** The user took a session out: nothing puts it in a group again but the user. */
  takeOut(sessionId: string): void {
    this.deps.db.update(sessions).set({ galaxyId: null, ungroupedAt: Date.now() }).where(eq(sessions.id, sessionId)).run();
    this.prune();
  }

  rename(id: string, name: string): boolean {
    const kept = galaxyName(name);
    return kept !== '' && this.deps.db.update(galaxies).set({ name: kept }).where(eq(galaxies.id, id)).run().changes > 0;
  }

  /** Ungroup: the user took every session out at once. The ids of those that stood in it. */
  dissolve(id: string): string[] {
    const ids = this.open(id).map((r) => r.id);
    this.deps.db.transaction((tx) => {
      tx.update(sessions).set({ galaxyId: null, ungroupedAt: Date.now() }).where(eq(sessions.galaxyId, id)).run();
      tx.delete(galaxies).where(eq(galaxies.id, id)).run();
    });
    return ids;
  }

  /**
   * A session another one started goes where that one is: into its group, or,
   * when it is in none and the setting allows it, into a new one with it,
   * under its name. A parent the user took out of a group starts none again.
   * True when the child is in a group now.
   */
  joinParent(parentId: string, childId: string): boolean {
    const { db, setting } = this.deps;
    if (setting(GALAXIES_ENABLED_KEY) !== 'true') return false;
    const parent = this.rows([parentId])?.[0];
    if (!parent || parent.purpose !== null) return false;
    const held = parent.galaxy_id;
    // A group its other sessions left stands for nothing: the parent is alone.
    const grouped = held !== null && this.open(held)
      .filter((r) => r.id !== childId).length >= GALAXY_MIN_SESSIONS;
    if (!grouped && (setting(GROUP_SPAWNED_KEY) === 'false' || parent.ungrouped_at !== null)) return false;
    if (held !== null) {
      db.update(sessions).set({ galaxyId: held }).where(eq(sessions.id, childId)).run();
      return true;
    }
    return this.create([parentId, childId], parent.title) !== null;
  }

  /** `/clear`: the session that takes an ended one's place takes its place in the group too. */
  succeed(oldId: string, newId: string): void {
    const old = this.rows([oldId])?.[0];
    if (!old) return;
    this.deps.db.update(sessions).set({ galaxyId: old.galaxy_id, ungroupedAt: old.ungrouped_at }).where(eq(sessions.id, newId)).run();
    // The old one is over for good: reopened, it is a session of its own.
    this.deps.db.update(sessions).set({ galaxyId: null }).where(eq(sessions.id, oldId)).run();
  }

  private prune(): void {
    pruneGalaxies(this.deps.db);
  }
}

/** Drops the groups no session names any more. */
export function pruneGalaxies(db: Pick<OrbitalDb, 'delete' | 'select'>): void {
  db.delete(galaxies)
    .where(notExists(db.select({ one: sql`1` }).from(sessions).where(eq(sessions.galaxyId, galaxies.id))))
    .run();
}

/** The group a row names, as the session carries it. */
export function galaxyOf(db: OrbitalDb, row: Pick<SessionRow, 'galaxy_id'>): SessionGalaxy | null {
  if (row.galaxy_id === null) return null;
  return db.select({ id: galaxies.id, name: galaxies.name }).from(galaxies).where(eq(galaxies.id, row.galaxy_id)).get() ?? null;
}
