import type { CSSProperties, ReactNode } from 'react'
import { spacedAgo } from '../lib/devices'
import type { MentionEntry, MentionList, MentionSection } from '../lib/orbitalCatalog'
import type { OrbitalKind } from '../lib/orbitalMentions'
import { STATE_TONE, stateColor, stateDot } from '../lib/stateStyle'
import { tagColor, type SessionStateKey } from '../lib/types'
import { KindGlyph } from '../ui/KindGlyph'
import { MemberDot } from '../ui/MemberDot'
import { ProviderLine } from '../ui/ProviderMark'
import { StateDot } from '../ui/StateDot'

/**
 * What the `#` list draws inside the completion popup's shell (canvas
 * `Feature - Mention list` 79b the list, 79c the five row kinds). The shell,
 * the keys and the selection are `CompletionPopup`'s; this is the header's
 * words, the section headings and each row's content.
 *
 * The phone's touch metrics (79e: 44 px rows, 30 px headings, larger type,
 * no key line) reach these through `data-mention-*` in `mobile/mobile.css`,
 * as every other phone metric does.
 */

/** A kind's section and header name (79b: SESSIONS, TAGS …). */
const KIND_LABEL: Record<OrbitalKind, string> = {
  session: 'SESSIONS',
  tag: 'TAGS',
  device: 'DEVICES',
  profile: 'PROFILES',
  model: 'MODELS',
}

/** `#tag:` and so on: what a section heading's narrowing part writes. */
export const kindTrigger = (kind: OrbitalKind) => `#${kind}:`

/** The header rail's two halves (79b, each state's header). */
export function mentionHeader(list: MentionList): { label: string; aside: ReactNode } {
  if (list.mode === 'browse') return { label: 'MENTIONS', aside: 'TYPE A KIND · #tag:' }
  const typed = list.prefix ? ` · “${list.prefix}”` : ''
  if (list.mode === 'kind' && list.kind) {
    const section = list.sections[0]
    const total = section?.total ?? 0
    // 79b "#tag:" ALL 5, "#session:" 14 · NEWEST FIRST; filtered inside the
    // kind the canvas draws nothing, so it counts the way the filter does.
    const aside = list.prefix
      ? `${list.matches} OF ${total}`
      : list.kind === 'session'
        ? `${total} · NEWEST FIRST`
        : `ALL ${total}`
    return { label: `${KIND_LABEL[list.kind]}${typed}`, aside }
  }
  const absent = list.absent.map((k) => `NO ${KIND_LABEL[k]}`).join(', ')
  return {
    label: `MENTIONS${typed}`,
    aside: (
      <>
        {list.matches} {list.matches === 1 ? 'MATCH' : 'MATCHES'}
        {/* 79e: the phone's header has no room for the kinds it did not find. */}
        {absent && <span data-mention-absent> · {absent}</span>}
      </>
    ),
  }
}

/**
 * 79b: a section's heading — the kind, a .06 rule, and with nothing typed
 * the count and the kind's trigger, which narrows the list to that kind.
 */
export function MentionHeading({
  section,
  browse,
  onNarrow,
}: {
  section: MentionSection
  browse: boolean
  onNarrow: (kind: OrbitalKind) => void
}) {
  return (
    <div
      data-mention-heading
      role="presentation"
      className="mt-0.5 flex h-6 items-center gap-2 px-3 font-mono fs-9.5 tracking-[0.14em] text-ink-900/50"
    >
      {KIND_LABEL[section.kind]}
      <span aria-hidden className="block h-px flex-1 bg-line/6" />
      {browse && (
        <span className="tracking-[0.06em]">
          <span className="text-ink-900/45">
            {section.entries.length} of {section.total} ·{' '}
          </span>
          <button
            type="button"
            tabIndex={-1}
            // 79b draws no hover for it: the cursor says it narrows.
            className="cursor-pointer text-ink-500/70"
            // The list never takes focus off the field.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onNarrow(section.kind)}
          >
            {kindTrigger(section.kind)}
          </button>
        </span>
      )}
    </div>
  )
}

/** The name with the typed prefix emphasised (79b “#cli”: the matched letters bold, in the brightest ink). */
function Emphasised({ text, at, length }: { text: string; at: number | null; length: number }) {
  if (at === null || length === 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <b className="font-bold text-ink-50">{text.slice(at, at + length)}</b>
      {text.slice(at + length)}
    </>
  )
}

/** 79c's laptop, drawn for every device the list names. */
const DeviceGlyph = () => <KindGlyph kind="laptop" untitled />

/** 79c PROFILES: a head over shoulders, 11 px square. */
function ProfileGlyph() {
  return (
    <span aria-hidden className="relative block h-[11px] w-[11px] flex-none">
      <span className="absolute left-[3px] top-0 block h-[5px] w-[5px] rounded-full border-[1.3px] border-current" />
      <span className="absolute bottom-0 left-0 block h-[5px] w-[11px] rounded-t-[6px] border-[1.3px] border-b-0 border-current" />
    </span>
  )
}

/**
 * 79c SESSIONS: the map's state, as the theme draws a session. Planets: the
 * planet's state ring (`stateDot(…, 'ring')`) — 9 px, a 1.6 px ring, filled
 * once DONE, a 6 px glow while it works. Desk: the small card with the state
 * bar on its left edge, drawn here because no primitive draws a Desk card
 * at this size.
 */
function SessionGlyph({ state, desk }: { state: SessionStateKey; desk: boolean }) {
  const color = stateColor(state)
  if (desk) {
    return (
      <span aria-hidden className="relative block h-[9px] w-3 flex-none rounded-[2px] border border-line/35 bg-raised">
        <span className="absolute bottom-px left-px top-px block w-[2px] rounded-[1px]" style={{ background: color }} />
      </span>
    )
  }
  return (
    <StateDot
      dot={stateDot(state, 'ring')}
      color={color}
      solidPx={9}
      hollowPx={9}
      ringPx={1.6}
      glow={STATE_TONE[state] === 'active'}
      glowPx={6}
    />
  )
}

/** 79c's right-hand words: mono 9.5 tracked .08em. */
function Aside({ children, className = 'text-ink-900/50', style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <span data-mention-aside className={`flex-none whitespace-nowrap font-mono fs-9.5 tracking-[0.08em] ${className}`} style={style}>
      {children}
    </span>
  )
}

/** One row's content: the 14 px glyph column, the name and its muted second part, the words on the right. */
export function MentionRowContent({
  entry,
  prefix,
  selected,
  desk,
  now,
}: {
  entry: MentionEntry
  prefix: string
  selected: boolean
  desk: boolean
  now: number
}) {
  const nameInk = selected ? 'text-ink-50' : 'text-ink-100/92'
  const name = <Emphasised text={entry.label} at={entry.match} length={prefix.length} />
  let glyph: ReactNode
  let sub: ReactNode = null
  let aside: ReactNode = null
  let mono = false
  switch (entry.kind) {
    case 'session': {
      glyph = <SessionGlyph state={entry.item.state} desk={desk} />
      // 79c: the device in muted ink only when it is not this one.
      const { elsewhere, provider } = entry.item
      const device = elsewhere && (
        <span className="inline-flex items-center gap-[5px]">
          <DeviceGlyph />
          {elsewhere.name}
        </span>
      )
      sub = provider ? <ProviderLine name={provider}>{device}</ProviderLine> : device
      aside = <Aside className="" style={{ color: stateColor(entry.item.state) }}>{entry.item.word}</Aside>
      break
    }
    case 'tag':
      // 79c TAGS: the tag's own hue, the one place in the list hue is used.
      glyph = <span aria-hidden className="block h-2 w-2 rounded-full" style={{ background: tagColor(entry.item.hue) }} />
      aside = <Aside>{entry.item.sessions} {entry.item.sessions === 1 ? 'SESSION' : 'SESSIONS'}</Aside>
      break
    case 'device':
      glyph = <DeviceGlyph />
      aside = entry.item.here ? (
        <Aside className="text-ink-900/60">THIS DEVICE</Aside>
      ) : entry.item.online ? (
        <Aside className="inline-flex items-center gap-[5px] text-ink-500/80">
          <MemberDot state="online" sizePx={6} tone="ink" />
          ONLINE
        </Aside>
      ) : (
        // 79c: offline is a hollow dot and the time since it was seen.
        <Aside className="inline-flex items-center gap-[5px]">
          <MemberDot state="offline" sizePx={6} tone="ink" />
          OFFLINE{entry.item.seenAt !== null ? ` · ${spacedAgo(entry.item.seenAt, now).toUpperCase()}` : ''}
        </Aside>
      )
      break
    case 'profile':
      glyph = <ProfileGlyph />
      if (entry.item.isDefault) aside = <Aside>DEFAULT</Aside>
      break
    case 'model':
      // 79c MODELS: the alias in mono, as it is typed, and its blurb muted.
      glyph = <span aria-hidden className="block h-[9px] w-[9px] flex-none rotate-45 border-[1.3px] border-current" />
      mono = true
      sub = entry.item.blurb || null
      break
  }
  return (
    <>
      <span data-mention-glyph className="grid w-3.5 flex-none place-items-center text-ink-500/70">
        {glyph}
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden whitespace-nowrap">
        <span
          data-mention-name
          className={[
            // 79c MODELS: the alias is what is typed, so it is never the part
            // that gives way; its blurb is cut instead.
            mono ? 'flex-none font-mono fs-12' : 'min-w-0 truncate fs-12.5 font-medium',
            nameInk,
          ].join(' ')}
        >
          {name}
        </span>
        {sub && (
          <span data-mention-sub className="min-w-0 truncate fs-11 text-ink-900/60">
            {sub}
          </span>
        )}
      </span>
      {aside}
    </>
  )
}
