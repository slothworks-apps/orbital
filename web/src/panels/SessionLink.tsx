import { openSession } from '../lib/openSession'
import { isPhone } from '../lib/platform'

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
