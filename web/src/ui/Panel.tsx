import type { CSSProperties, ReactNode } from 'react'
import { isMac } from '../lib/platform'

export interface PanelProps {
  /**
   * Which edge the panel docks to, or a free-floating glass card. Controls
   * width/position classes.
   *
   * `subagent` is the read-only agent panel (canvas 11b) — its OWN docked
   * right-edge recipe, distinct from `right`'s (the detail panel's glassy,
   * blurred glass): flatter and darker, with an inset shadow instead of a
   * drop shadow, so the two read as depth-separated when they sit side by
   * side (spec 2026-09-22-subagent-transcript-panel-design.md § 8, "three
   * cues separate the two panels ... a depth step"). Fixed chrome, not a
   * layout concern — it is what canvas 11b draws for the panel on its own,
   * with no detail panel beside it at all.
   */
  side?: 'left' | 'right' | 'float' | 'subagent'
  /** Collapses the panel to a narrow rail (docked sides only). The caller decides what content to show. */
  collapsed?: boolean
  /**
   * Tag hue (0-360) for the outer bloom the export paints around the detail
   * panel when a session is open (1b: `0 0 40px oklch(80% .13 210 / .08)`).
   * Omitted = no bloom, which is what 1g shows.
   */
  glowHue?: number
  /**
   * Live width in CSS px for a docked panel, replacing the side's fixed
   * width class — the detail panel's drag handle drives this. Ignored while
   * `collapsed` (the rail width wins) and meaningless for `float`.
   */
  widthPx?: number
  /**
   * Set false during a pointer drag so the width tracks the cursor 1:1 —
   * 420ms of easing behind the pointer feels broken. Back to true at rest
   * so collapse/expand keeps the canvas timing.
   */
  widthTransition?: boolean
  /**
   * The panel IS the window — the detail panel alone in a detached window
   * (spec: 2026-09-23-detached-session-windows-design). It takes the whole
   * width and wears `windowChrome` in place of the side's glass. Wins over
   * `widthPx` and `glowHue`. The subagent panel beside it takes the whole
   * width of the column its caller gives it, in `subagentWindowChrome`.
   */
  fill?: boolean
  /**
   * Layout-only passthrough (margin, grid-area, absolute positioning offsets).
   * Never use this to override internal panel styling (bg/border/blur) — variants are props-driven.
   */
  className?: string
  children?: ReactNode
}

// Widths verbatim from the export: 300px sidebar (1a), 450px detail panel
// (1b), 380px subagent panel default (11b — the task-8 brief's minimum/
// clamp logic overrides this via `widthPx`, same as the detail panel's own
// drag handle does).
const sideWidth: Record<NonNullable<PanelProps['side']>, string> = {
  left: 'w-[300px]',
  right: 'w-[450px]',
  subagent: 'w-[380px]',
  float: '',
}

// Docked panels float with an outer margin (artboard 1a/1b) at 14px; the
// centred modal panels (1e/1h) round one notch harder at 16px.
const sideRounding: Record<NonNullable<PanelProps['side']>, string> = {
  left: 'rounded-[14px]',
  right: 'rounded-[14px]',
  subagent: 'rounded-[14px]',
  float: 'rounded-2xl',
}

/**
 * The two docked panels do NOT share one recipe: the sidebar (1a/1b/1g) is
 * the lighter of the two, while the detail panel (1b/1g) sits denser and
 * carries a brighter edge and a deeper drop shadow. Neither blurs the map,
 * although the canvas draws them as frosted glass: a `backdrop-filter` over
 * the WebGL canvas is recomputed on every map frame, and at the fill's
 * opacity the blurred map barely showed through (adr
 * docked-panels-are-opaque-not-frosted-glass).
 */
const sideChrome: Record<NonNullable<PanelProps['side']>, string> = {
  left: [
    'bg-gradient-to-b from-panel-solid/92 to-space-deep/95',
    'border border-line/16',
    'shadow-[0_30px_80px_color-mix(in_oklab,_var(--color-shadow)_50%,_transparent),inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_6%,_transparent)]',
  ].join(' '),
  right: [
    'bg-gradient-to-b from-panel-solid/95 to-space-deep/97',
    'border border-line/18',
    'shadow-[0_30px_80px_color-mix(in_oklab,_var(--color-shadow)_55%,_transparent),inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_6%,_transparent)]',
  ].join(' '),
  // Canvas 11b, verbatim: no blur at all (it is meant to read as flatter and
  // darker than `right`, not as another pane of the same glass), a plain
  // dark gradient, and an INSET shadow — 24px positive x-offset — instead of
  // a drop shadow, so the panel's own left inner edge reads as recessed.
  subagent: [
    'bg-gradient-to-b from-panel/90 to-space/94',
    'border border-line/10',
    'shadow-[inset_24px_0_40px_-28px_color-mix(in_oklab,_var(--color-shadow)_90%,_transparent),inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_3%,_transparent)]',
  ].join(' '),
  // `float` is the centred 1120px-wide modal panel of 1e/1h — it sits over a
  // scrim rather than over the map, so it is the densest and most opaque of
  // the three, with a much deeper shadow.
  float: [
    'bg-gradient-to-b from-raised/88 to-space-deep/94',
    'border border-line/20 backdrop-blur-[28px]',
    'shadow-[0_40px_120px_color-mix(in_oklab,_var(--color-shadow)_70%,_transparent),inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_7%,_transparent)]',
  ].join(' '),
}

/**
 * A panel that fills a window of its own (canvas `Feature - Detached window`
 * 22b): none of the glass. macOS draws the corners, the hairline and the
 * shadow, and there is nothing behind the panel to blur, so the fill is the
 * detail panel's own two stops taken to full opacity. No radius, no border,
 * no blur, no bloom.
 */
const windowChrome = 'bg-gradient-to-b from-raised to-space-deep'

/**
 * Row 1's left inset in a detached window, where the row doubles as the
 * title bar: wide enough to clear the traffic lights main places on it
 * (22b). Rows below keep the header's own padding. The detail panel's row 1
 * and the swapped subagent panel's (canvas 25b) both use it.
 */
export const WINDOW_STRIP_INSET_PX = 80

/**
 * Row 1's left padding in a detached window: room for the traffic lights on
 * the Mac; off it the window has the system's frame and no lights, so the row
 * keeps `ownPx` (its usual padding), or its class's when that is undefined.
 */
export function windowStripPadding(ownPx?: number): { paddingLeft: number } | undefined {
  if (isMac()) return { paddingLeft: WINDOW_STRIP_INSET_PX }
  return ownPx === undefined ? undefined : { paddingLeft: ownPx }
}

/**
 * The subagent panel beside the detail panel in a detached window (spec:
 * 2026-09-23-detached-session-windows-design § The subagent panel in the
 * window). No gutter and no glass, so of 11b's cues between the two panels it
 * keeps the depth step: its own flatter, darker stops, the inset shadow on
 * its left edge, and its hairline on that one shared edge only. The dashed
 * top seam is the panel's own (`SubagentPanel`). Provisional until canvas
 * 22f; this is the one place the separation lives.
 */
const subagentWindowChrome = [
  'bg-gradient-to-b from-panel/90 to-space/94',
  'border-l border-line/10',
  'shadow-[inset_24px_0_40px_-28px_color-mix(in_oklab,_var(--color-shadow)_90%,_transparent)]',
].join(' ')

/** Drop shadow list for `sideChrome[side]`, re-stated so the hue bloom can extend it. */
const sideShadow: Record<NonNullable<PanelProps['side']>, string> = {
  left: '0 30px 80px color-mix(in oklab, var(--color-shadow) 50%, transparent), inset 0 1px 0 color-mix(in oklab, var(--color-highlight) 6%, transparent)',
  right: '0 30px 80px color-mix(in oklab, var(--color-shadow) 55%, transparent), inset 0 1px 0 color-mix(in oklab, var(--color-highlight) 6%, transparent)',
  // No hue bloom on this panel in the canvas (11b draws none, matching the
  // detail panel's own "omitted = no bloom" convention above) — restated
  // here only so every `side` has an entry and `glowHue` stays type-safe if
  // a future caller ever passes one anyway.
  subagent: 'inset 24px 0 40px -28px color-mix(in oklab, var(--color-shadow) 90%, transparent), inset 0 1px 0 color-mix(in oklab, var(--color-highlight) 3%, transparent)',
  float: '0 40px 120px color-mix(in oklab, var(--color-shadow) 70%, transparent), inset 0 1px 0 color-mix(in oklab, var(--color-highlight) 7%, transparent)',
}

export function Panel({
  side = 'float',
  collapsed = false,
  glowHue,
  widthPx,
  widthTransition = true,
  fill = false,
  className,
  children,
}: PanelProps) {
  const useLiveWidth = !fill && !collapsed && side !== 'float' && widthPx !== undefined
  const width = fill
    ? 'w-full'
    : collapsed
      ? side === 'float'
        ? ''
        : 'w-14'
      : useLiveWidth
        ? ''
        : sideWidth[side]

  // The bloom is hue-dependent, so it can't live in a static class — it
  // replaces the whole shadow list when present (1b). The live width joins
  // it for the same reason: a dragged number can't be a class.
  const bloom = !fill && glowHue !== undefined
  const style: CSSProperties | undefined =
    bloom || useLiveWidth
      ? {
          ...(bloom
            ? { boxShadow: `${sideShadow[side]}, 0 0 40px oklch(var(--tb-l) var(--tb-c) ${glowHue} / 0.08)` }
            : undefined),
          ...(useLiveWidth ? { width: widthPx } : undefined),
        }
      : undefined

  return (
    <div
      data-side={side}
      data-collapsed={collapsed}
      style={style}
      className={[
        fill
          ? side === 'subagent'
            ? subagentWindowChrome
            : windowChrome
          : `${sideChrome[side]} ${sideRounding[side]}`,
        width,
        // Collapse/expand timing verbatim from the canvas export; dropped
        // during a drag so the width tracks the pointer (see widthTransition).
        widthTransition ? 'transition-[width] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>
  )
}
