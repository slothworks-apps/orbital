/** A round is read from its agent and listed nowhere (spec 2027-01-02-standing-agents-design § Where the user sees it). */

import { isNull, ne, or } from 'drizzle-orm';
import { sessions } from '../db/schema.js';
import type { SessionPurpose } from '../types.js';

/** Whether a session with this purpose is kept out of every list, on this device and told to others. */
export const isHiddenPurpose = (purpose: unknown): boolean => purpose === ('standing_round' satisfies SessionPurpose);

/** The same as a condition on the `sessions` table. */
export const notARound = () => or(isNull(sessions.purpose), ne(sessions.purpose, 'standing_round'));
