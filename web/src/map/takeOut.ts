/** How near the edge of the open map a session is let go to be taken out of its group (canvas `Feature - Galaxy` 85d). */
const TAKE_OUT_EDGE_PX = 48

/** Whether the pointer is at the edge of what the panels leave of `surface`. `sides` narrows the left and right edges where things stand up against them. */
export function atMapEdge(
  e: { clientX: number; clientY: number },
  surface: Element,
  insets: { left: number; right: number; top: number },
  sides = { left: TAKE_OUT_EDGE_PX, right: TAKE_OUT_EDGE_PX },
): boolean {
  const rect = surface.getBoundingClientRect()
  return (
    e.clientX - rect.left < insets.left + sides.left ||
    rect.right - e.clientX < insets.right + sides.right ||
    e.clientY - rect.top < insets.top + TAKE_OUT_EDGE_PX ||
    rect.bottom - e.clientY < TAKE_OUT_EDGE_PX
  )
}
