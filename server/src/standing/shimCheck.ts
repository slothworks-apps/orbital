/**
 * The check a round's shim runs before the real program (spec
 * 2027-01-02-standing-agents-design § What it may do; adr
 * a-standing-agent-works-in-rounds): `shimCheck <roundDir> <program> <args…>`.
 * Exit 0 to let the program run, 1 with the refusal on stderr otherwise. Built
 * on its own (`standingCheck.mjs`) so that it loads nothing of the server.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { programGoesOut, type RoundBounds } from './rules.js';

const [dir, program, ...args] = process.argv.slice(2);

let bounds: RoundBounds;
try {
  bounds = JSON.parse(readFileSync(join(dir, 'bounds.json'), 'utf8')) as RoundBounds;
} catch {
  process.stderr.write('The bounds of this round cannot be read, so the command is refused.\n');
  process.exit(1);
}

const no = programGoesOut(program, args, bounds);
if (no) {
  process.stderr.write(`${no}\n`);
  process.exit(1);
}
