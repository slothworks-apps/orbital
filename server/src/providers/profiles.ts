import { UNOWNED_CLAUDE_DIR_ID } from '../claudeDirs/paths.js';

/**
 * The profile a session's row is in, as the drivers take it. In none is the
 * provider's own default, which has no row in `claude_dirs`.
 */
export const profileOf = ({ claudeDirId }: { claudeDirId: number }): { claudeDirId?: number } =>
  (claudeDirId === UNOWNED_CLAUDE_DIR_ID ? {} : { claudeDirId });
