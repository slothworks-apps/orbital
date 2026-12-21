import { swatch } from './palette'
import type { SessionStateKey } from './types'

/**
 * How each session state is drawn — the one mapping every state surface
 * reads (canvas `Feature - State colours` 24a–24e, spec
 * 2026-09-24-state-colours-design). `sessionStateKey` in `types.ts` decides
 * WHICH state a session is in; this decides its colour and its dot.
 *
 * Colour follows urgency, not the word: four tokens cover the seven states.
 * Shape carries the meaning and colour backs it up — solid / hollow / no dot
 * times breathing / pulsing / steady — so every state still reads in
 * greyscale.
 */

/** The four urgency levels plus the muted one, each a `--state-*` token in `theme.css`. */
export type StateTone = 'input' | 'interrupted' | 'done' | 'active' | 'pending' | 'neutral'

export const STATE_TONE: Record<SessionStateKey, StateTone> = {
  needs_input: 'input',
  interrupted: 'interrupted',
  done: 'done',
  waiting: 'active',
  working: 'active',
  // Canvas 66: a session not started yet is never amber, and brighter than idle.
  setting_up: 'pending',
  not_started: 'pending',
  idle: 'neutral',
  ended: 'neutral',
}

/** The CSS colour of a tone — always the token, so `theme.css` stays the one place a hex lives for the DOM. */
export const stateToneColor = (tone: StateTone): string => `var(--state-${tone})`

/** The CSS colour a state's word and dot take. */
export const stateColor = (key: SessionStateKey): string => stateToneColor(STATE_TONE[key])

/**
 * `--state-input` as a literal, for the one consumer that cannot read a CSS
 * variable: the planet's needs-input ripple ring, a three.js material. It
 * mirrors `--color-warning` in `theme.css`, which `--state-input` aliases —
 * change one, change the other.
 */
export const STATE_INPUT_HEX = '#ffbb7b'

/**
 * A state colour's border: the colour mixed toward transparent by one of the
 * `--state-border-a*` shares (24d: "Borders use color-mix(in oklch,
 * var(--state-x) 50%, transparent)").
 */
export const stateBorder = (color: string, share: 'chip' | 'map' | 'map-rest'): string => {
  const alpha =
    share === 'chip'
      ? 'var(--state-border-a)'
      : share === 'map'
        ? 'var(--state-border-a-map)'
        : 'var(--state-border-a-map-rest)'
  return `color-mix(in oklch, ${color} ${alpha}, transparent)`
}

/**
 * A state word's ink while its session's device is offline: what it last said
 * is not live, so the word drops to the muted ink (canvas 50e/50f `MUT`).
 */
export const OFFLINE_STATE_INK = swatch('ink-900', 0.6)

/** `half` is SETTING UP's ring with its left half filled (canvas 66c `dotBg`). */
export type DotShape = 'solid' | 'hollow' | 'half' | 'none'
/** `breathe` is `orbital-breathe` (2.4s, to .45); `pulse` is `orbital-pulse` (1.6s, to .3). */
export type DotMotion = 'breathe' | 'pulse' | 'steady'
export interface StateDot {
  shape: DotShape
  motion: DotMotion
}

/**
 * Where a state is drawn, as far as its dot is concerned:
 *
 * - `label` — the map pill in label mode (24a), and the sidebar row and the
 *   summary line, which spell the word out beside the same dots.
 * - `dot` — the map pill in dot mode (24e). The word is gone at rest, so the
 *   dot alone has to carry the state and every pill state gets one,
 *   INTERRUPTED and DONE included.
 * - `chip` — the detail header's chip (24c), which also draws WORKING's
 *   pulsing dot and IDLE's steady one.
 * - `ring` — a session row of the composer's `#` list (canvas `Feature -
 *   Mention list` 79c): the planet's state ring for every state, filled once
 *   DONE, nothing moving — the row's word beside it says the rest.
 */
export type StateSurface = 'label' | 'dot' | 'chip' | 'ring'

const NONE: StateDot = { shape: 'none', motion: 'steady' }

const LABEL_DOTS: Record<SessionStateKey, StateDot> = {
  needs_input: { shape: 'solid', motion: 'breathe' },
  waiting: { shape: 'hollow', motion: 'pulse' },
  interrupted: NONE,
  done: NONE,
  working: NONE,
  // SETTING UP wears no pill; NOT STARTED's pill has the hollow ring (66b).
  setting_up: NONE,
  not_started: { shape: 'hollow', motion: 'steady' },
  idle: NONE,
  ended: NONE,
}

const DOT_MODE_DOTS: Record<SessionStateKey, StateDot> = {
  ...LABEL_DOTS,
  interrupted: { shape: 'solid', motion: 'steady' },
  done: { shape: 'hollow', motion: 'steady' },
  // Only a Desk card wears it: the map draws SETTING UP without a pill.
  setting_up: { shape: 'half', motion: 'steady' },
}

const CHIP_DOTS: Record<SessionStateKey, StateDot> = {
  ...LABEL_DOTS,
  working: { shape: 'solid', motion: 'pulse' },
  // Canvas 66c `PILL`: half filled while setting up, hollow once it failed.
  setting_up: { shape: 'half', motion: 'steady' },
  idle: { shape: 'solid', motion: 'steady' },
}

const HOLLOW: StateDot = { shape: 'hollow', motion: 'steady' }

const RING_DOTS: Record<SessionStateKey, StateDot> = {
  needs_input: HOLLOW,
  waiting: HOLLOW,
  interrupted: HOLLOW,
  done: { shape: 'solid', motion: 'steady' },
  working: HOLLOW,
  setting_up: HOLLOW,
  not_started: HOLLOW,
  idle: HOLLOW,
  ended: HOLLOW,
}

const DOTS: Record<StateSurface, Record<SessionStateKey, StateDot>> = {
  label: LABEL_DOTS,
  dot: DOT_MODE_DOTS,
  chip: CHIP_DOTS,
  ring: RING_DOTS,
}

/**
 * The dot a state wears on a given surface. `gate` is a harness gate waiting
 * for the user's OK (`gateWaits`): NEEDS INPUT's solid dot, held steady rather
 * than breathing, because a gate can wait all night (canvas 30a-d, 30i).
 */
export const stateDot = (key: SessionStateKey, surface: StateSurface, gate = false): StateDot =>
  gate && key === 'needs_input' ? { shape: 'solid', motion: 'steady' } : DOTS[surface][key]

/** A state's dot held steady while `still` (the session's device is offline, canvas 50e): its shape kept, nothing breathes or pulses. */
export const stillDot = (dot: StateDot, still: boolean): StateDot => (still ? { ...dot, motion: 'steady' } : dot)

/** The CSS class that animates a dot, or none for a steady one. */
export const dotMotionClass = (motion: DotMotion): string | undefined =>
  motion === 'breathe' ? 'orbital-breathe' : motion === 'pulse' ? 'orbital-pulse' : undefined

/** Settings → Appearance → MAP: how the map's state pills are drawn (ADR state-labels-are-dots-first-on-the-map). */
export type MapStatePills = 'dot' | 'label'

/** A hollow dot's ring, CSS px — the same on every surface (24a–24e: `border: 1.5px solid`). */
export const STATE_DOT_RING_PX = 1.5

const FULL_WORD: Record<Exclude<SessionStateKey, 'waiting'>, string> = {
  needs_input: 'NEEDS INPUT',
  interrupted: 'INTERRUPTED',
  done: 'DONE',
  working: 'WORKING',
  setting_up: 'SETTING UP',
  not_started: 'NOT STARTED',
  idle: 'IDLE',
  ended: 'ENDED',
}

/**
 * A state's word. `awaiting` is how many things a WAITING session waits on,
 * agents and background tasks together (`awaitedCount`). `short` is the
 * sidebar row's form (24c): the row has room for about eleven characters, so
 * NEEDS INPUT becomes `INPUT` and WAITING carries the count (`WAITING · 2`).
 * The long form is the detail row's, which says only `WAITING FOR` and lets
 * the chips beside it carry the nouns (canvas 26d); the map's pill spells
 * them out itself (`waitingLabel`).
 */
export function stateWord(key: SessionStateKey, awaiting: number, short = false): string {
  if (key === 'waiting') return short ? `WAITING · ${awaiting}` : 'WAITING FOR'
  if (short && key === 'needs_input') return 'INPUT'
  return FULL_WORD[key]
}
