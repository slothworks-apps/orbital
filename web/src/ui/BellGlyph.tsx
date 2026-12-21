/**
 * The armed alert's bell (canvas `Feature - Armed alert` 81b, THE BUTTON):
 * a dome, its rim and the clapper under it, built from boxes like the other
 * strip glyphs (`UtilityButton`) so the stroke stays `STROKE` at every size.
 * An outline while nothing is armed, filled once something is. It takes the
 * colour of where it sits and never a state colour.
 *
 * `size` is the glyph's width; the canvas draws it at 12 (the strip, the
 * menu's moments), 11 (the menu's steps), 10 (the chip, the step bells, the
 * card and the transcript row) and 9 (a legend). Every box is the 12 px one
 * scaled; the strokes are not.
 */
const STROKE = 1.4

/** The 12 px bell of 81b's strip button, verbatim; the other sizes scale it. */
const AT_12 = {
  height: 13,
  dome: { left: 1.6, top: 0.6, width: 8.8, height: 9, radiusTop: 4.6, radiusBottom: 1 },
  rimTop: 9,
  clapper: { left: 4.4, top: 10.9, width: 3.2, height: 2, radius: 1.6 },
} as const

export function BellGlyph({ armed, size = 12 }: { armed: boolean; size?: number }) {
  const k = size / 12
  const px = (n: number) => `${(n * k).toFixed(2)}px`
  const { dome, clapper } = AT_12
  return (
    // `block`: an inline box ignores width and height (web/CLAUDE.md).
    <span aria-hidden className="relative block shrink-0" style={{ width: `${size}px`, height: px(AT_12.height) }}>
      <span
        className="absolute box-border block"
        style={{
          left: px(dome.left),
          top: px(dome.top),
          width: px(dome.width),
          height: px(dome.height),
          border: `${STROKE}px solid currentColor`,
          borderBottom: 0,
          borderRadius: `${px(dome.radiusTop)} ${px(dome.radiusTop)} ${px(dome.radiusBottom)} ${px(dome.radiusBottom)}`,
          background: armed ? 'currentColor' : 'transparent',
        }}
      />
      <span
        className="absolute left-0 block rounded-[1px] bg-current"
        style={{ top: px(AT_12.rimTop), width: `${size}px`, height: `${STROKE}px` }}
      />
      <span
        className="absolute block bg-current"
        style={{
          left: px(clapper.left),
          top: px(clapper.top),
          width: px(clapper.width),
          height: px(clapper.height),
          borderRadius: `0 0 ${px(clapper.radius)} ${px(clapper.radius)}`,
        }}
      />
    </span>
  )
}
