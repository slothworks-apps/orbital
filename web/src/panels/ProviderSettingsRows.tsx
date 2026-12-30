import { useEffect, useState } from 'react'
import { CODEX_ENABLED_KEY, CODEX_PATH_KEY, DEFAULT_PROVIDER, type ApiProvider } from '@orbital/shared/providers'
import { useOrbital } from '../store/store'
import { Toggle } from '../ui/Checkbox'
import { useProfileAccount } from '../store/useProfileAccount'
import { ProviderCard, type ProviderCardProps, type ProviderProgram } from './ProviderCard'
import { Row, ScopeSection, SectionLabel, useGroupSharing } from './settingsRows'

/** How often what still runs of a switched off provider is counted again while it is shown. */
const RUNNING_AGAIN_MS = 10_000

/** What Settings knows of a provider beside what the server says of it. */
const ABOUT: Record<string, { maker: string; pathKey: string; guide: string }> = {
  codex: { maker: 'OpenAI', pathKey: CODEX_PATH_KEY, guide: 'https://developers.openai.com/codex/cli' },
}

function programOf({ status, message, program, lowestVersion }: ApiProvider): ProviderProgram {
  switch (status) {
    case 'checking':
      return { state: 'looking' }
    case 'too_old':
      return {
        state: status,
        version: program?.version,
        message: lowestVersion
          ? `Orbital needs ${lowestVersion} or newer. Update it the way you installed it; Orbital checks again by itself.`
          : message,
      }
    case 'not_found':
    case 'failed':
      return { state: status, message }
    default:
      return { state: 'found', path: program?.path ?? null, version: program?.version }
  }
}

/** What runs on of the providers that are switched off, a sentence for each; null when nothing does. */
export function runningOnLine(providers: readonly ApiProvider[], inGroup: boolean): string | null {
  const lines = providers.flatMap(({ name, status, running = 0 }) => {
    if (status !== 'off' || running === 0) return []
    const sessions = running === 1 ? `1 ${name} session is` : `${running} ${name} sessions are`
    return [`${sessions} at work or waiting for you${inGroup ? ' on this device' : ''}.`]
  })
  if (lines.length === 0) return null
  return [...lines, ...(inGroup ? ['The switch is for the whole group.'] : [])].join(' ')
}

/** A provider's card with the account of its default profile, which is the one a session starts on unless told otherwise. */
function ConnectedCard({ provider, ...card }: { provider: ApiProvider } & Omit<ProviderCardProps, 'name' | 'program' | 'account'>) {
  const profile = useOrbital((s) => s.defaultProfiles[provider.id])
  const program = programOf(provider)
  const { account, actions, error } = useProfileAccount(profile, undefined, program.state === 'found')
  return (
    <ProviderCard
      {...card}
      name={provider.name}
      program={program}
      account={account ?? (provider.status === 'not_logged_in' ? { state: 'signed_out' } : null)}
      accountActions={actions}
      accountError={error}
    />
  )
}

/**
 * Settings → Experimental → PROVIDERS (canvas 84e): the switch, and while it
 * is on, what each provider other than Claude needs on this device.
 */
export function ProviderSettingsRows({
  settings,
  patchAndSet,
}: {
  settings: Record<string, string | undefined>
  patchAndSet: (patch: Record<string, string>) => Promise<boolean>
}) {
  const on = settings[CODEX_ENABLED_KEY] === 'true'
  const providers = useOrbital((s) => s.providers)
  const load = useOrbital((s) => s.loadProviders)
  const runningOn = runningOnLine(providers, useGroupSharing().shown)
  const [checking, setChecking] = useState(false)
  const check = async () => {
    setChecking(true)
    await load({ refresh: true })
    setChecking(false)
  }
  useEffect(() => {
    void load({ refresh: true })
  }, [load])
  const counts = !on && runningOn !== null
  useEffect(() => {
    if (!counts) return
    const again = setInterval(() => void load(), RUNNING_AGAIN_MS)
    return () => clearInterval(again)
  }, [counts, load])
  const save = async (patch: Record<string, string>) => {
    if (!(await patchAndSet(patch))) return
    // Its profiles come and go with it.
    await Promise.all([load({ refresh: true }), useOrbital.getState().loadClaudeDirs()])
  }

  return (
    <ScopeSection keys={[CODEX_ENABLED_KEY]}>
      <SectionLabel first>PROVIDERS</SectionLabel>
      <Row
        title="Providers other than Claude"
        setting={CODEX_ENABLED_KEY}
        desc={
          <>
            Start and follow sessions that run on Codex. Claude sessions stay as they are. Switched off, Codex sessions leave the map and keep running.
            {counts && <div className="mt-1">{runningOn}</div>}
          </>
        }
      >
        <Toggle
          aria-label="Providers other than Claude"
          checked={on}
          onChange={(checked) => void save({ [CODEX_ENABLED_KEY]: checked ? 'true' : 'false' })}
        />
      </Row>
      {on &&
        providers
          .filter((p) => p.id !== DEFAULT_PROVIDER && p.status !== 'off')
          .map((p) => {
            const about = Object.hasOwn(ABOUT, p.id) ? ABOUT[p.id] : undefined
            const path = (about && settings[about.pathKey]) ?? ''
            return (
              <div key={p.id} className="pb-3.5">
                <ConnectedCard
                  provider={p}
                  maker={about?.maker}
                  path={path}
                  onSetPath={about ? (next) => void save({ [about.pathKey]: next }) : undefined}
                  onCheck={() => void check()}
                  checking={checking}
                  onInstallGuide={about ? () => window.open(about.guide, '_blank', 'noopener') : undefined}
                />
              </div>
            )
          })}
    </ScopeSection>
  )
}
