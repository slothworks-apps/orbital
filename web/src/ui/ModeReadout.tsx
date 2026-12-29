import type { PermissionModeInfo } from '@orbital/shared/providers'
import { BUILT_IN_MODES, modeSentence } from '../lib/providers'
import { ModeMark } from './ModeMark'
import { Tooltip } from './Tooltip'

/**
 * The detail-panel header's permission-mode readout (canvas 2d, 2e): a 24×22
 * box holding nothing but the mark, with the name and the description one
 * hover — or one Tab — away.
 *
 * It replaced a mono chip spelling the mode out, which spent ~90px of a 450px
 * header restating a word the user picked when they launched the session.
 *
 * Focusable on purpose. The box is the only thing in the header that carries
 * meaning in colour, so a keyboard user has to be able to reach it and hear
 * what it says; the `aria-label` carries the mode name and the tooltip
 * supplies the description through `aria-describedby`.
 */
export function ModeReadout({
  mode,
  modes = BUILT_IN_MODES.list,
}: {
  mode: string
  /** The modes of the session's provider. */
  modes?: readonly PermissionModeInfo[]
}) {
  const info = modes.find((m) => m.id === mode)
  if (!info) return null
  return (
    <Tooltip title={info.name} description={modeSentence(info)} align="right">
      <span
        tabIndex={0}
        // A graphic that carries meaning: `img` + a name is how a screen
        // reader gets the mode out of a coloured mark.
        role="img"
        data-mode={mode}
        aria-label={`permission mode: ${info.name}`}
        className={[
          'flex h-[22px] w-6 items-center justify-center rounded-[5px] border',
          'border-line/20 bg-space/50 transition-colors',
          // 2e: the border goes accent on hover and on focus, so the box reads
          // as something you can point at rather than as a printed swatch.
          'outline-none hover:border-accent/55 focus-visible:border-accent/55',
        ].join(' ')}
      >
        <ModeMark mode={info} modes={modes} size="header" />
      </span>
    </Tooltip>
  )
}

/**
 * In place of the mark, a mode whose provider's list this device was not
 * given: its own word, since a mark would claim what it asks about.
 */
export function UnlistedMode({ mode, touch = false }: { mode: string; touch?: boolean }) {
  const word = mode.replace(/^\W+/, '')
  return (
    <span
      title={`Permission mode ${word}`}
      aria-label={`permission mode: ${word}`}
      role="img"
      className={`inline-flex min-w-0 max-w-28 items-center border border-line/20 px-[7px] font-mono text-ink-200/85 ${
        touch ? 'h-7 rounded-[6px] fs-11' : 'h-[22px] rounded-[5px] bg-space/50 fs-10.5'
      }`}
    >
      <span className="truncate">{word}</span>
    </span>
  )
}
