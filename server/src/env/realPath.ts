import { realpathSync } from 'node:fs';

/** A path with its links resolved, or null when it does not exist. */
export function realPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
