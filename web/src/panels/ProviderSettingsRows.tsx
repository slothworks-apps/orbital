import { useEffect, useState } from 'react'
import { CODEX_ENABLED_KEY, CODEX_PATH_KEY, DEFAULT_PROVIDER, type ApiProvider } from '@orbital/shared/providers'
import { useOrbital } from '../store/store'
import { Toggle } from '../ui/Checkbox'
import { ProviderCard, type ProviderProgram } from './ProviderCard'
import { Row, ScopeSection, SectionLabel } from './settingsRows'

/** What Settings knows of a provider beside what the server says of it. */
const ABOUT: Record<string, { maker: string; pathKey: string; guide: string }> = {
  codex: { maker: 'OpenAI', pathKey: CODEX_PATH_KEY, guide: 'https://developers.openai.com/codex/cli' },
}

function programOf(provider: ApiProvider, path: string): ProviderProgram {
  switch (provider.status) {
    case 'checking':
      return { state: 'looking' }
    case 'not_found':
    case 'too_old':
    case 'failed':
      return { state: provider.status, message: provider.message }
    default:
      return { state: 'found', path: path || null }
  }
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
  const [checking, setChecking] = useState(false)
  const check = async () => {
    setChecking(true)
    await load({ refresh: true })
    setChecking(false)
  }
  useEffect(() => {
    void load({ refresh: true })
  }, [load])
  const save = async (patch: Record<string, string>) => {
    if (await patchAndSet(patch)) await load({ refresh: true })
  }

  return (
    <ScopeSection keys={[CODEX_ENABLED_KEY]}>
      <SectionLabel first>PROVIDERS</SectionLabel>
      <Row
        title="Providers other than Claude"
        setting={CODEX_ENABLED_KEY}
        desc="Start and follow sessions that run on Codex. Claude sessions stay as they are. Switched off, Codex sessions leave the map and keep running."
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
                <ProviderCard
                  name={p.name}
                  maker={about?.maker}
                  program={programOf(p, path)}
                  path={path}
                  onSetPath={about ? (next) => void save({ [about.pathKey]: next }) : undefined}
                  onCheck={() => void check()}
                  checking={checking}
                  onInstallGuide={about ? () => window.open(about.guide, '_blank', 'noopener') : undefined}
                  account={p.status === 'not_logged_in' ? { state: 'signed_out', message: p.message } : undefined}
                />
              </div>
            )
          })}
    </ScopeSection>
  )
}
