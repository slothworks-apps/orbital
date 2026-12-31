/**
 * Galaxies: several ordinary sessions of one task folded into one body on
 * the map (spec 2026-12-29-galaxy-design). The interface calls one a group.
 * It changes only how sessions are shown.
 */

/** Settings → Experimental → Galaxies. Off, every session is its own planet and the stored groups wait. */
export const GALAXIES_ENABLED_KEY = 'galaxies_enabled';

/**
 * Whether a session outside any group and the one it starts become a new
 * group. On unless `'false'`. A session started inside a group joins it
 * whatever this says.
 */
export const GROUP_SPAWNED_KEY = 'group_spawned_sessions';

export const GALAXY_NAME_MAX = 80;

/** The group a session is in, as every session carries it. */
export interface SessionGalaxy {
  id: string;
  name: string;
}

/** The fewest sessions a group is shown with: below it, the sessions stand alone. */
export const GALAXY_MIN_SESSIONS = 2;

/** What ending a group answers: the sessions it ended, and those of them it stopped mid-turn. */
export interface EndGalaxyResult {
  ended: string[];
  cutOff: string[];
}
