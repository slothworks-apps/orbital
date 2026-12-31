/** "3/7", from the figure the session carries. Never a percentage. */
export function figureOf(figure: { done: number; total: number }): string {
  return `${figure.done}/${figure.total}`
}
