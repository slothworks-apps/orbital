/**
 * The regex a `path_matches` tag rule's pattern stands for, before the
 * server expands a leading `~`.
 *
 * A pattern wrapped in slashes, `/orbital/`, is read the way a JavaScript
 * regex literal is written: the slashes are delimiters, not part of the
 * path. Read literally, `/orbital/` would match the folders inside a project
 * but never the project's own directory, whose path does not end in a slash.
 * Every path the literal reading matched still matches, since the body is a
 * part of it. No flags are taken after the closing slash: `/projects/vim` is
 * a path, not `projects` with the flags `vim`.
 */
export function pathPatternSource(pattern: string): string {
  const trimmed = pattern.trim();
  return trimmed.length > 2 && trimmed.startsWith('/') && trimmed.endsWith('/')
    ? trimmed.slice(1, -1)
    : trimmed;
}
