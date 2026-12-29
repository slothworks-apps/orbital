import { useEffect } from 'react'
import { sessionProviderName } from '../../lib/providers'
import { useOrbital } from '../../store/store'
import { alertNotificationId } from '../alert/ring'
import { notificationId } from '../notify'
import { removeDeliveredNotification } from '../platform/localNotify'
import { openStore, storeUrl } from '../platform/store'
import { StateLine } from '../session/StateLine'
import { useMobile } from '../state'
import { clientRef } from '../transport/clientRef'
import { MobileScreen, SecondaryButton } from '../ui'
import { usePhoneUpdate } from '../update/state'
import { useSessionAsleep } from '../useDevice'

/**
 * A session on a provider this app has no words for (canvas 84g "NEWER APP,
 * PROVIDER IT DOESN'T KNOW"): its name, its state and what to do about it.
 * The conversation is not read, and stopping, answering and approving wait for
 * the update.
 */
export function UnknownProviderScreen({ id }: { id: string }) {
  const session = useOrbital((s) => s.sessions[id])
  const offline = useSessionAsleep(id)
  const goBack = useMobile((s) => s.goBack)
  useEffect(() => {
    clientRef.seen(id)
    void removeDeliveredNotification(notificationId(id))
    void removeDeliveredNotification(alertNotificationId(id))
  }, [id])
  if (!session) return null
  const provider = sessionProviderName(session)

  const header = (
    <div className="flex h-13 items-center gap-1 px-1.5">
      <button
        type="button"
        aria-label="Back to sessions"
        onClick={() => goBack()}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] fs-28 leading-none text-ink-200/85"
      >
        ‹
      </button>
      <div className="min-w-0 flex-1 pr-2">
        <h1 className="truncate fs-16.5 font-bold tracking-[-0.01em]">{session.title || 'Untitled session'}</h1>
        <div className="mt-0.5 truncate font-mono fs-10.5 text-ink-900/65">{provider}</div>
      </div>
    </div>
  )

  return (
    <MobileScreen header={header} footer={<UpdateFooter />} scroll={false}>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-[34px] text-center">
        <StateLine session={session} offline={offline} />
        <h2 className="fs-19 font-bold text-balance">This session runs on {provider}</h2>
        <p className="fs-14 leading-[1.55] text-pretty text-ink-600/88">
          This version of Orbital doesn’t know it yet. Update the app to read and control it. The session goes on meanwhile.
        </p>
      </div>
    </MobileScreen>
  )
}

/**
 * The way to a newer app: the update this phone has downloaded, else its
 * store. Where there is neither, the words say where it will come from.
 */
function UpdateFooter() {
  const downloaded = usePhoneUpdate((s) => s.shown !== null && s.source !== null)
  const restart = usePhoneUpdate((s) => s.restart)
  const store = storeUrl()
  return (
    <div className="px-4 pb-1.5 pt-2.5">
      {downloaded || store !== null ? (
        <SecondaryButton onClick={() => (downloaded ? restart() : openStore(store!))}>Update Orbital</SecondaryButton>
      ) : (
        <p className="py-2.5 text-center fs-13 text-ink-900/70">Orbital updates itself when a newer version is out.</p>
      )}
    </div>
  )
}
