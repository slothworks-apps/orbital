import { swatch } from '../lib/palette'
import type { CSSProperties } from 'react'

/** A device group member's state as its dot draws it. */
export type MemberDotState = 'online' | 'offline' | 'linking' | 'notLinked' | 'update'

/**
 * A member's state dot (canvas 50a ROWS, 50i, 50k MEMBER STATE, 50f
 * `fbDot`/`fbDotBd`; logic.js `DOT`): the accent while online, every other
 * state neutral — a hollow ring offline, a dashed one while linking, a faint
 * one while not linked; an ink dot while its Orbital is too old. Nothing moves.
 */
const MEMBER_DOT: Record<MemberDotState, CSSProperties> = {
  online: { background: 'var(--color-accent)' },
  offline: { border: '1.3px solid color-mix(in oklab, var(--color-ink-600) 60%, transparent)' },
  linking: { border: '1.3px dashed color-mix(in oklab, var(--color-ink-600) 60%, transparent)' },
  notLinked: { border: '1.3px solid color-mix(in oklab, var(--color-ink-600) 32%, transparent)' },
  update: { background: swatch('ink-100', 0.85) },
}

/**
 * `ink`: the dot beside a word in the same ink, which carries the state
 * itself (canvas `Feature - Mention list` 79c, a device row's ONLINE and
 * OFFLINE): online a solid ink dot, offline a hollow one; no accent. Only
 * the two states a mention row shows.
 */
const INK_DOT: Partial<Record<MemberDotState, CSSProperties>> = {
  online: { background: swatch('ink-500', 0.85) },
  offline: { border: `1.2px solid ${swatch('ink-900', 0.5)}` },
}

/**
 * The one dot every device surface draws a member with — Settings → Devices
 * on the desktop and the phone, the device pill's RUNS ON card, and the
 * composer's `#` list (`tone="ink"`). Only the size and the tone differ per
 * surface; each passes its canvas's own.
 */
export function MemberDot({ state, sizePx, tone = 'accent' }: { state: MemberDotState; sizePx: number; tone?: 'accent' | 'ink' }) {
  return (
    <span
      aria-hidden
      className="box-border block shrink-0 rounded-full"
      style={{ width: sizePx, height: sizePx, ...((tone === 'ink' && INK_DOT[state]) || MEMBER_DOT[state]) }}
    />
  )
}
