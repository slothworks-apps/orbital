import { useState } from 'react'
import { addedLabel, CDN_HOST_EXAMPLE, cdnHostField, cdnHostRows, viewsStateLine, withCdnHost, withoutCdnHost } from '../lib/cdnHosts'
import { VIEWS_CDN_HOSTS_KEY, VIEWS_ENABLED_KEY, viewsEnabled } from '../lib/experimental'
import { Button } from '../ui/Button'
import { Toggle } from '../ui/Checkbox'
import { Input } from '../ui/Input'
import { LockGlyph } from './ViewsGlyphs'
import { ViewGlyph } from './ViewParts'
import { Row, ScopeSection, SectionLabel, SettingsInLink } from './settingsRows'

/**
 * Views in Settings (canvas `Feature - Views` 69f; spec
 * 2026-11-18-generated-views-design § CDN hosts): its switch in Labs, and
 * while it is on, in Permissions, the CDN hosts a view's scripts load from
 * without asking — the built-in ones locked, the user's with Remove, and a
 * field to add one. The list is this Mac's (`views_cdn_hosts` is per device);
 * turning Views off keeps it.
 */

type Settings = Record<string, string | undefined>
type PatchAndSet = (patch: Record<string, string>) => Promise<boolean>

export function ViewsLabsRow({
  settings,
  patchAndSet,
  onOpenSettings,
}: {
  settings: Settings
  patchAndSet: PatchAndSet
  onOpenSettings: () => void
}) {
  const on = viewsEnabled(settings)
  const state = viewsStateLine(on, settings[VIEWS_CDN_HOSTS_KEY])
  return (
    <Row
      labs
      title="Views"
      icon={
        <span className="flex text-ink-200/80">
          <ViewGlyph />
        </span>
      }
      setting={VIEWS_ENABLED_KEY}
      desc="A session can show its answer as a small page in the transcript: a chart, a table, a picker or a form. It runs isolated and in your colours."
    >
      <Toggle
        aria-label="Views"
        checked={on}
        onChange={(checked) => void patchAndSet({ [VIEWS_ENABLED_KEY]: checked ? 'true' : 'false' })}
      />
      {state && <span className="font-mono fs-11 text-ink-200/80">{state}</span>}
      {on && <SettingsInLink section="Permissions" onOpen={onOpenSettings} />}
    </Row>
  )
}

/** Permissions → VIEWS. */
export function ViewsHostsGroup({ settings, patchAndSet }: { settings: Settings; patchAndSet: PatchAndSet }) {
  if (!viewsEnabled(settings)) return null
  return (
    <ScopeSection keys={[VIEWS_CDN_HOSTS_KEY]}>
      <SectionLabel>VIEWS · SCRIPTS LOAD FROM THESE HOSTS WITHOUT ASKING</SectionLabel>
      <CdnHosts stored={settings[VIEWS_CDN_HOSTS_KEY]} patchAndSet={patchAndSet} />
    </ScopeSection>
  )
}

function CdnHosts({
  stored,
  patchAndSet,
}: {
  stored: string | undefined
  patchAndSet: (patch: Record<string, string>) => Promise<boolean>
}) {
  const [typed, setTyped] = useState('')
  const field = cdnHostField(typed, stored)
  const wrong = field.state === 'bad' || field.state === 'dup'
  const now = Date.now()

  async function add() {
    if (field.state !== 'ok' || field.host === null) return
    if (await patchAndSet({ [VIEWS_CDN_HOSTS_KEY]: withCdnHost(stored, field.host, Date.now()) })) setTyped('')
  }

  return (
    <>
      {cdnHostRows(stored).map((row) => (
        <div
          key={row.host}
          className="grid min-h-[38px] grid-cols-[18px_minmax(0,1fr)_auto_auto] items-center gap-3 border-t border-line/8 py-1"
        >
          <span className="flex w-[18px] text-ink-900/60">{row.builtIn && <LockGlyph />}</span>
          <span className={`truncate font-mono fs-12.5 ${row.builtIn ? 'text-ink-200/80' : 'text-ink-100'}`}>
            {row.host}
          </span>
          <span className="font-mono fs-10.5 text-ink-900/60">
            {row.addedAt === null ? 'built in' : addedLabel(row.addedAt, now)}
          </span>
          {row.builtIn ? (
            // 69f: a built-in row keeps Remove's place empty, so the metas line up.
            <span className="block w-[72px]" />
          ) : (
            // 69f: no confirm — adding it back is one line.
            <Button
              variant="hairline"
              size="labs-row"
              onClick={() => void patchAndSet({ [VIEWS_CDN_HOSTS_KEY]: withoutCdnHost(stored, row.host) })}
            >
              Remove
            </Button>
          )}
        </div>
      ))}
      <form
        className="flex items-center gap-2.5 border-t border-line/8 pb-1.5 pt-3"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <Input
          font="mono"
          size="sm"
          className="min-w-0 flex-1"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={`Add a host, e.g. ${CDN_HOST_EXAMPLE}`}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label="Add a CDN host"
          invalid={wrong}
        />
        {/* 69f: Add stays dim until there is something to add. */}
        <Button type="submit" variant="hairline" size="labs" disabled={field.state !== 'ok'}>
          Add
        </Button>
      </form>
      <div className={`fs-11.5 leading-[1.5] [text-wrap:pretty] ${wrong ? 'text-danger-soft' : 'text-ink-900/60'}`}>
        {field.help}
      </div>
    </>
  )
}
