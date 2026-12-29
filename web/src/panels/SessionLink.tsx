import { openSession } from '../lib/openSession'
import { isPhone } from '../lib/platform'
import { tagColor } from '../lib/types'

/** The dot of the other session in a row between two sessions: its tag's colour, neutral without one (canvas 84d). */
export function SessionTagDot({ hue }: { hue: number | null }) {
  return (
    <span
      aria-hidden
      className="block size-1.5 flex-none rounded-full"
      style={{ background: hue === null ? 'var(--state-neutral)' : tagColor(hue) }}
    />
  )
}

/** `open ↗` at the end of such a row (canvas 84d). */
export function OpenSessionLink({ id, title }: { id: string; title: string }) {
  return (
    <button
      type="button"
      title={`Open ${title}`}
      aria-label={`Open ${title}`}
      onClick={() => openSession(id)}
      className={['cursor-pointer text-sky hover:underline', isPhone() ? '-mr-3 h-11 px-3' : ''].join(' ')}
    >
      open ↗
    </button>
  )
}
