import { Html } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import type { ComponentProps } from 'react'

/**
 * drei's `<Html>`, mounted only once the canvas has its event target.
 *
 * Without a `portal`, drei appends its overlay to `events.connected`, falling
 * back to the canvas's parent node while that is unset. R3F connects the
 * events after the scene's first commit, so every `<Html>` mounted in it sees
 * the fallback first and the real target a moment later. drei's root effect
 * depends on that target: it drops its React root and creates a second one on
 * the SAME element. The first root's first commit can land after the second
 * root has drawn, and React clears the container on a root's first commit —
 * so the overlay is left empty while its React tree believes it is mounted.
 * A planet came up with no name and stayed that way, because nothing ever
 * mounts that root again (docs/fixes/planet-label-missing-after-load.md).
 *
 * Waiting for the connection keeps the target fixed for the overlay's whole
 * life. The steady state is the same element drei settles on anyway, so
 * stacking and event bubbling do not change. An overlay with its own
 * `portal` waits for the same moment and for the portal's element: drei
 * reads `portal.current` during render, and a ref attaching later re-renders
 * nothing, so a portal still empty at mount would move the target too.
 */
export function MapHtml(props: ComponentProps<typeof Html>) {
  const connected = useThree((state) => state.events.connected)
  if (!connected || (props.portal && !props.portal.current)) return null
  return <Html {...props} />
}
