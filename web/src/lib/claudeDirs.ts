import type { ClaudeDirRefusal } from './api'
import { DEFAULT_PROVIDER } from '@orbital/shared/providers'
import { homePath } from './format'
import type { ClaudeDirName } from './types'

/** Where the New session choice was prefilled from — the hint beside its label (canvas 44c, 44d). */
export type ClaudeDirPrefillSource = 'planet' | 'last' | 'default' | 'first'

/**
 * The Claude directory a new session opens on, and which step chose it,
 * shared by the desktop's New session dialog and the phone's screen (spec
 * 2026-10-04-multiple-claude-directories-design § 3): the selected planet's
 * directory, then the last launch's choice, then the default. A directory
 * removed since, or missing on disk (it cannot be chosen, canvas 44f), falls
 * through to the next step; with none of the three usable, the first usable
 * directory there is, else the first at all. Null only when there are no
 * directories (a Mac from before the feature).
 */
export function claudeDirPrefill(input: {
  dirs: readonly ClaudeDirName[]
  planet: number | null | undefined
  last: number | null | undefined
  fallback: number | null | undefined
}): { id: number; from: ClaudeDirPrefillSource } | null {
  const { dirs, planet, last, fallback } = input
  const steps: Array<[number | null | undefined, ClaudeDirPrefillSource]> = [
    [planet, 'planet'],
    [last, 'last'],
    [fallback, 'default'],
  ]
  for (const [id, from] of steps) {
    if (id != null && dirs.some((d) => d.id === id && claudeDirChoosable(d))) return { id, from }
  }
  const first = dirs.find(claudeDirChoosable) ?? dirs[0]
  return first ? { id: first.id, from: 'first' } : null
}

/** Where New session's profile stands before anything is picked, and the planet that lent it. */
export interface ProfilePrefill {
  id: number
  from: ClaudeDirPrefillSource
  planet?: string
}

/**
 * `claudeDirPrefill` of each provider among its own profiles, by the
 * provider's id: going to another provider and back finds each as it was.
 */
export function profilePrefills(input: {
  dirs: readonly ClaudeDirName[]
  planet: { claudeDirId?: number | null; title?: string | null } | null
  last: Readonly<Record<string, number>>
  fallback: Readonly<Record<string, number>>
}): Record<string, ProfilePrefill> {
  const out: Record<string, ProfilePrefill> = {}
  for (const provider of new Set(input.dirs.map(providerOfDir))) {
    const prefill = claudeDirPrefill({
      dirs: dirsOfProvider(input.dirs, provider),
      planet: input.planet?.claudeDirId,
      last: input.last[provider],
      fallback: input.fallback[provider],
    })
    if (prefill) out[provider] = { ...prefill, ...(prefill.from === 'planet' ? { planet: input.planet?.title ?? undefined } : {}) }
  }
  return out
}

/** `claudeDirPrefill`'s directory alone. */
export function openingClaudeDir(input: Parameters<typeof claudeDirPrefill>[0]): number | null {
  return claudeDirPrefill(input)?.id ?? null
}

/**
 * A directory can be launched under unless it is known to be missing on disk.
 * A Mac from before the presence was sent says nothing, and that is choosable.
 */
export function claudeDirChoosable(dir: ClaudeDirName): boolean {
  return dir.exists !== false
}

/**
 * ⌘D in New session (canvas 44f "Keyboard"): the next directory after
 * `current` in Settings order, skipping missing ones and wrapping around.
 * `current` itself when nothing else can be chosen.
 */
export function nextClaudeDir(dirs: readonly ClaudeDirName[], current: number | null): number | null {
  const start = dirs.findIndex((d) => d.id === current)
  for (let step = 1; step <= dirs.length; step++) {
    const dir = dirs[(start + step + dirs.length) % dirs.length]
    if (dir && claudeDirChoosable(dir)) return dir.id
  }
  return current
}

/** The words of a directory name, as the monogram reads them. */
function nameWords(name: string): string[] {
  return name.trim().split(/\s+/).filter(Boolean)
}

/** The first `n` characters of a word, by code point, so an emoji or an accented letter is not split. */
function lead(word: string | undefined, n: number): string {
  return Array.from(word ?? '')
    .slice(0, n)
    .join('')
}

/**
 * Every directory's monogram (canvas 44f "Monogram"): the first letter of the
 * first word; on a clash with another directory, the initials of the first
 * two words; and a one-word name the first two letters — unless its clash is
 * already gone once the longer names took their initials ("Work" beside "Work
 * Enterprise" stays W, beside WE; "Personal" beside "Playground" is PE, PL).
 * Uppercase, at most two characters, derived again on every rename.
 */
export function claudeDirMonograms(dirs: readonly ClaudeDirName[]): Map<number, string> {
  const words = new Map(dirs.map((d) => [d.id, nameWords(d.name)]))
  const first = new Map(dirs.map((d) => [d.id, lead(words.get(d.id)?.[0], 1).toUpperCase() || '?']))
  const providers = new Map(dirs.map((d) => [d.id, providerOfDir(d)]))
  // Another provider's profile stands under its own name: the same letter there is no clash (canvas 84e).
  const clashes = (id: number, of: Map<number, string>) =>
    dirs.some((o) => o.id !== id && of.get(o.id) === of.get(id) && providers.get(o.id) === providers.get(id))

  // A name of two or more words takes its initials on a clash.
  const initials = new Map(first)
  for (const d of dirs) {
    const w = words.get(d.id) ?? []
    if (w.length >= 2 && clashes(d.id, first)) initials.set(d.id, (lead(w[0], 1) + lead(w[1], 1)).toUpperCase())
  }
  // A one-word name that still clashes takes its first two letters.
  const out = new Map(initials)
  for (const d of dirs) {
    const w = words.get(d.id) ?? []
    if (w.length < 2 && clashes(d.id, initials)) out.set(d.id, lead(w[0], 2).toUpperCase() || '?')
  }
  return out
}

/** A Claude directory's path as it is shown: `~` for the home directory (`homePath`). */
export function claudeDirDisplayPath(path: string): string {
  return homePath(path)
}

/**
 * The mark's tooltip (canvas 44f "Tooltip", renamed in 62f): `Profile: Work ·
 * ~/.claude-work · jan@acme.com`, the path and the e-mail only when known.
 */
export function claudeDirTooltip(dir: ClaudeDirName): string {
  return [`Profile: ${dir.name}`, dir.path ? claudeDirDisplayPath(dir.path) : null, dir.account ?? null]
    .filter(Boolean)
    .join(' · ')
}

/**
 * The line under a directory's name in a picker (canvas 44c, 44d): its path
 * and account, or that it is missing on disk.
 */
export function claudeDirSubline(dir: ClaudeDirName): string {
  if (!claudeDirChoosable(dir)) return 'not found on disk'
  return [dir.path ? claudeDirDisplayPath(dir.path) : null, dir.account ?? null].filter(Boolean).join(' · ')
}

/** What a directory mark draws: the monogram, the name beside it, and the tooltip. */
export interface ClaudeDirMarkInfo {
  id: number
  mono: string
  name: string
  title: string
}

export function providerOfDir(dir: Pick<ClaudeDirName, 'provider'>): string {
  return dir.provider ?? DEFAULT_PROVIDER
}

/** The profiles of one provider: each belongs to one, and they are only chosen between among its own (canvas 84e). */
export function dirsOfProvider<T extends ClaudeDirName>(dirs: readonly T[], provider: string): T[] {
  return dirs.filter((d) => providerOfDir(d) === provider)
}

/**
 * A session's directory mark when it is worth showing: only with two or more
 * of its provider's directories configured (§ 8, canvas 44f "One directory" —
 * with one, nothing changes anywhere). Null for a session of a directory the list does not hold.
 */
export function claudeDirMark(
  dirs: readonly ClaudeDirName[],
  claudeDirId: number | null | undefined,
  monograms: Map<number, string> = claudeDirMonograms(dirs),
): ClaudeDirMarkInfo | null {
  if (dirs.length < 2 || claudeDirId == null) return null
  const dir = dirs.find((d) => d.id === claudeDirId)
  if (!dir || dirsOfProvider(dirs, providerOfDir(dir)).length < 2) return null
  return { id: dir.id, mono: monograms.get(dir.id) ?? '?', name: dir.name, title: claudeDirTooltip(dir) }
}

/** A refused directory change, as one plain sentence for the Settings row. */
export function claudeDirRefusalSentence(error: ClaudeDirRefusal): string {
  switch (error) {
    case 'path_required':
      return 'Enter the profile’s path.'
    case 'not_absolute':
      return 'The path has to be absolute — start it with / or ~/.'
    case 'no_such_directory':
      return 'There is no directory at that path.'
    case 'not_a_directory':
      return 'That path is a file, not a directory.'
    case 'duplicate':
      return 'That folder is already a profile.'
    case 'name_required':
      return 'Give the profile a name.'
    case 'not_found':
      return 'That profile was removed in the meantime.'
    case 'last_directory':
      return 'The last profile cannot be removed.'
  }
}
