/**
 * Where the composer's completion list keeps its selection and its order
 * while it is open, and what ⏎ does in it. Pure; `CompletionPopup` holds
 * the state.
 */

import type { OrbitalKind } from './orbitalMentions'

/**
 * What the list is filtering by: the trigger, the kind typed after `#` and
 * the prefix. A change of it is a new list (canvas 9e: "rows swap
 * instantly, and selection resets to row 0"); the same filter with its rows
 * moved — another session's activity reordering the mention list — is not.
 */
export function completionFilter(context: { kind: string; prefix: string; of?: OrbitalKind | null }): string {
  return `${context.kind}\u0000${context.of ?? ''}\u0000${context.prefix}`
}

/** The row the selection was on, followed across a reorder; the top on a new filter, or when that row is gone. */
export function selectionAfter(
  before: { filter: string; ids: readonly string[]; selected: number },
  after: { filter: string; ids: readonly string[] },
): number {
  if (before.filter !== after.filter) return 0
  const id = before.ids[before.selected]
  const at = id === undefined ? -1 : after.ids.indexOf(id)
  return at === -1 ? 0 : at
}

/**
 * `items` in the order they were shown first under the same filter
 * (`shown`, their ids then): those still there keep their places, new ones
 * follow in their own order. Rows do not jump under the pointer while the
 * list stays open; a new filter (null `shown`) takes `items` as they come.
 */
export function keepShownOrder<T>(items: readonly T[], idOf: (item: T) => string, shown: readonly string[] | null): T[] {
  if (!shown) return [...items]
  const place = new Map(shown.map((id, i) => [id, i]))
  const kept = items.filter((item) => place.has(idOf(item)))
  kept.sort((a, b) => place.get(idOf(a))! - place.get(idOf(b))!)
  return [...kept, ...items.filter((item) => !place.has(idOf(item)))]
}

/**
 * Whether ⏎ accepts the selected row. `#` is common in prose, so on a bare
 * filter after `#` (`#refactor`: no kind typed, something after the `#`)
 * that the user has not moved through (no arrow key, no pointer over a
 * row), ⏎ is the composer's own — it sends, as with no list — and only Tab
 * accepts. `#` alone, a typed kind (`#tag:`, `#session:fi`), a moved
 * selection, and the `/` and `@` lists accept on ⏎.
 */
export function enterAccepts(
  context: { kind: string; prefix: string; of?: OrbitalKind | null },
  moved: boolean,
): boolean {
  if (context.kind !== 'mention' || moved) return true
  return (context.of ?? null) !== null || context.prefix === ''
}
