import { useCallback, useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { thisDevice } from '../lib/platform'
import { api, type ClaudeDirRefusal } from '../lib/api'
import { DEFAULT_PROVIDER, providerNameOf, type ApiProvider } from '@orbital/shared/providers'
import { claudeDirDisplayPath, claudeDirMonograms, claudeDirRefusalSentence, dirsOfProvider, providerOfDir } from '../lib/claudeDirs'
import { canChooseDirectory, pickDirectory, UNREACHABLE_FOLDER } from '../lib/desktop'
import { reportError, reportFailure } from '../lib/errors'
import type { ClaudeDirInfo } from '../lib/types'
import { refusalOf, useProfileLogins } from '../store/profileLogins'
import { openSettingsSection, useOrbital } from '../store/store'
import { useProfileAccount } from '../store/useProfileAccount'
import { Button } from '../ui/Button'
import { ClaudeDirMark } from '../ui/ClaudeDirMark'
import { useEscapeLayer } from '../ui/escapeLayer'
import { Input } from '../ui/Input'
import { MenuButton, type MenuEntry } from '../ui/Menu'
import { Segmented } from '../ui/Segmented'
import { useProviders } from '../store/useProviders'
import { ProfileAccount, ProfileGroup } from './ProfileGroup'
import { ProfileLoginRow } from './ProfileLoginRow'

/** Settings key: the directory a launch without a choice runs under. Mirrors `server/src/claudeDirs/keys.ts`. */
export const DEFAULT_CLAUDE_DIR_KEY = 'default_claude_dir'

/** 44a's add form: its height and its fade, on the canvas's curve. */
const ADD_FORM_TRANSITION =
  'grid-template-rows .36s cubic-bezier(.2,.8,.25,1), opacity .24s ease var(--add-delay), transform .36s cubic-bezier(.2,.8,.25,1)'

/** 44a: the bordered list. */
const FRAME = 'flex flex-col rounded-[11px] border border-line/12 bg-space/45'

type Editing = { id: number; field: 'name' | 'path' } | null

/**
 * Settings → Profiles: the profiles (Claude directories) Orbital watches and
 * launches under (spec 2026-10-04-multiple-claude-directories-design § 1;
 * canvas 44a, moved and renamed in 62c and 62f). A bordered list — the mark
 * (with two or more), the name and DEFAULT, the path with its quiet notes,
 * its logins (`ProfileLoginRow`, spec 2026-10-21-log-in-from-orbital-design
 * § 4), and a ⋯ menu to rename, change the path, make default or remove.
 * Renaming and the path are edited in the row; removing asks in the row;
 * adding opens a form at the list's foot. A missing profile is one muted
 * note, never an error.
 *
 * `machine` shows another Mac's profiles (62g): their logins only. Adding,
 * removing and editing a profile stay on the Mac that owns it, so the list
 * there has no ⋯ and no Add profile.
 */
export function ClaudeDirsRows({
  active,
  makeDefault,
  onSaved,
  machine,
  macName = thisDevice(),
}: {
  /** The section is on screen: the list is read on each visit. */
  active: boolean
  /** Settings' own PATCH, so the default lands in the store the same way every setting does. */
  makeDefault: (patch: Record<string, string>) => Promise<unknown>
  onSaved: () => void
  machine?: string
  /** The Mac the list is on, as its notes name it. */
  macName?: string
}) {
  const remote = machine !== undefined
  /** Null until the read lands, and after a failed one: nothing is drawn rather than a guess. */
  const [dirs, setDirs] = useState<ClaudeDirInfo[] | null>(null)
  /** Another Mac refused the list: this device lacks its `manage` grant, or it is older than Profiles from afar. */
  const [refused, setRefused] = useState<'no_grant' | 'older_mac' | null>(null)
  const succeeded = useProfileLogins((s) => s.succeeded)
  const [editing, setEditing] = useState<Editing>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const monograms = useMemo(() => claudeDirMonograms(dirs ?? []), [dirs])
  const known = useProviders(machine, active)

  /** The list as this section draws it. */
  const readList = useCallback(async () => {
    try {
      const list = await api.listClaudeDirs(machine)
      if (list) setDirs(list)
      setRefused(null)
    } catch (err) {
      // The list stays as it was; the rest of Settings works without it.
      const refusal = remote ? refusalOf(err) : null
      if (refusal) {
        setRefused(refusal)
        setDirs(null)
      }
    }
  }, [machine, remote])

  const reload = useCallback(async () => {
    await readList()
    // The marks and the dialog's choice read the names from the store.
    if (!remote) await useOrbital.getState().loadClaudeDirs()
  }, [readList, remote])

  useEffect(() => {
    if (!active) return
    setEditing(null)
    setConfirming(null)
    setAdding(false)
    void reload()
  }, [active, reload])

  // A login that succeeded changes the account a row names (spec § 2); the
  // store's own list is read again where the success landed.
  useEffect(() => {
    if (active && succeeded > 0) void readList()
  }, [active, succeeded, readList])

  // Escape peels an open edit, confirm or form before it closes Settings.
  const peeling = editing !== null || confirming !== null || adding
  useEscapeLayer(active && peeling, () => {
    setEditing(null)
    setConfirming(null)
    setAdding(false)
  })

  /** A directory added or moved brings sessions the server does not push: the list is read again. */
  const reloadSessions = () => {
    void useOrbital
      .getState()
      .loadSessions()
      .catch(() => {})
  }

  const remove = async (dir: ClaudeDirInfo) => {
    setConfirming(null)
    try {
      const result = await api.removeClaudeDir(dir.id)
      if (result && 'error' in result) {
        reportError(new Error(claudeDirRefusalSentence(result.error)), 'Could not remove the profile')
        return
      }
      onSaved()
      await reload()
      reloadSessions()
    } catch (err) {
      reportError(err, 'Could not remove the profile')
    }
  }

  const setDefault = async (dir: ClaudeDirInfo) => {
    if (providerOfDir(dir) === DEFAULT_PROVIDER) await makeDefault({ [DEFAULT_CLAUDE_DIR_KEY]: String(dir.id) })
    else {
      try {
        await api.updateClaudeDir(dir.id, { isDefault: true })
        onSaved()
      } catch (err) {
        reportError(err, 'Could not change the default profile')
      }
    }
    await reload()
  }

  /** Saves one field of a row; resolves with the refusal to show, or null. */
  const update = async (dir: ClaudeDirInfo, patch: { name?: string; path?: string }) => {
    const result = await api.updateClaudeDir(dir.id, patch)
    if ('error' in result) return result.error
    setEditing(null)
    onSaved()
    await reload()
    if (patch.path !== undefined) reloadSessions()
    return null
  }

  const startEdit = (id: number, field: 'name' | 'path') => {
    setConfirming(null)
    setAdding(false)
    setEditing({ id, field })
  }

  /** Nothing changed: the edit closes without a request. */
  const unchanged = (): Promise<null> => {
    setEditing(null)
    return Promise.resolve(null)
  }

  if (refused) {
    // 62g: what this device may not do on that Mac, and where it can be done.
    return (
      <div className="py-[13px] fs-12 leading-[1.5] text-ink-900/70 [text-wrap:pretty]">
        {refused === 'no_grant'
          ? `${macName} does not let this device look after its profiles. Turn on Upkeep of this Mac for this device in ${macName}’s Settings → Devices, or log in on ${macName}.`
          : `${macName} runs an Orbital too old to show its profiles here. Update it, or log in on ${macName}.`}
      </div>
    )
  }
  if (dirs === null) return null
  const providers = [...new Set(dirs.map(providerOfDir))].map((id) => {
    const provider = known.find((p) => p.id === id)
    return { id, name: providerNameOf(id, provider?.name), provider }
  })
  const grouped = providers.some(({ id }) => id !== DEFAULT_PROVIDER)
  // `shown`: one provider's. The default and the last one are each provider's own.
  const list = (shown: ClaudeDirInfo[], provider?: { name: string; provider: ApiProvider | undefined }) => (
    <ul className="flex flex-col">
      {shown.map((dir, index) => {
        const missing = !dir.exists
        const claudes = providerOfDir(dir) === DEFAULT_PROVIDER
        const last = shown.length <= 1
        const rest = shown.filter((d) => d.id !== dir.id)
        const field = editing?.id === dir.id ? editing.field : null
        return (
          <li
            key={dir.id}
            data-claude-dir={dir.id}
            className={[
              'flex flex-col border-t',
              index === 0 ? 'border-transparent' : 'border-line/8',
            ].join(' ')}
          >
            <div className={`box-border flex min-h-[62px] ${claudes ? 'items-start' : 'items-center'} gap-3 py-3 pl-4 pr-2.5`}>
              {(grouped || shown.length >= 2) && (
                <span className="mt-px flex">
                  <ClaudeDirMark mono={monograms.get(dir.id) ?? '?'} size="phone" missing={missing} />
                </span>
              )}
              <div className={`flex min-w-0 flex-col gap-[5px] ${claudes || field !== null ? 'flex-1' : 'w-[190px] flex-none'}`}>
                {field === 'name' ? (
                  <InlineEdit
                    label="Profile name"
                    font="sans"
                    initial={dir.name}
                    onSave={(name) => (name === dir.name ? unchanged() : update(dir, { name }))}
                  />
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={[
                        'fs-13.5 font-semibold [overflow-wrap:anywhere]',
                        missing ? 'text-ink-100/70' : 'text-ink-100',
                      ].join(' ')}
                    >
                      {dir.name}
                    </span>
                    {dir.isDefault && (
                      <span className="flex-none rounded-[4px] border border-line/22 px-1.5 py-px font-mono fs-9 tracking-[0.12em] text-ink-500/80">
                        DEFAULT
                      </span>
                    )}
                  </div>
                )}
                {field === 'path' ? (
                  <InlineEdit
                    label="Profile path"
                    font="mono"
                    initial={claudeDirDisplayPath(dir.path)}
                    browse
                    onSave={(path) =>
                      path === claudeDirDisplayPath(dir.path) ? unchanged() : update(dir, { path })
                    }
                  />
                ) : (
                  <div className="flex flex-wrap items-baseline gap-1.5 font-mono fs-11 text-ink-900/65">
                    <span
                      className={[
                        '[overflow-wrap:anywhere]',
                        missing ? 'text-ink-900/50' : 'text-ink-900/70',
                      ].join(' ')}
                    >
                      {claudeDirDisplayPath(dir.path)}
                    </span>
                    {dir.overriddenByEnv && (
                      <span className="text-ink-900/50">· set by ORBITAL_CLAUDE_DIR · read-only</span>
                    )}
                    {missing && <span className="text-ink-900/50">· not found on disk</span>}
                  </div>
                )}
              </div>
              {!claudes && field === null && dir.exists && (
                <OtherAccount
                  dir={dir}
                  name={provider?.name ?? ''}
                  provider={provider?.provider}
                  machine={machine}
                  active={active}
                />
              )}
              {!claudes && field === null && !dir.exists && <span className="flex-1" />}
              {!remote && <RowMenu
                entries={[
                  { key: 'rename', label: 'Rename', onSelect: () => startEdit(dir.id, 'name') },
                  {
                    key: 'path',
                    label: 'Change path…',
                    note: dir.overriddenByEnv ? 'set by env' : undefined,
                    disabled: dir.overriddenByEnv,
                    onSelect: () => startEdit(dir.id, 'path'),
                  },
                  {
                    key: 'default',
                    label: 'Make default',
                    note: dir.isDefault ? 'is default' : undefined,
                    disabled: dir.isDefault,
                    onSelect: () => void setDefault(dir),
                  },
                  {
                    key: 'remove',
                    label: 'Remove',
                    note: last ? 'last one' : undefined,
                    disabled: last,
                    onSelect: () => {
                      setEditing(null)
                      setAdding(false)
                      setConfirming(dir.id)
                    },
                  },
                ]}
              />}
            </div>
            {/* Its account, Claude Design and the logins (62c): Claude's. */}
            {claudes && <ProfileLoginRow dir={dir} machine={machine} active={active} macName={macName} />}
            {confirming === dir.id && (
              <div className="mb-3 ml-4 mr-2.5 flex items-center gap-3 rounded-[9px] border border-line/16 bg-space/60 px-3 py-[11px]">
                <span className="min-w-0 flex-1 fs-12.5 leading-[1.5] text-ink-400/88 [text-wrap:pretty]">
                  Stop watching {claudeDirDisplayPath(dir.path)}? Nothing on disk is deleted. Its sessions leave the
                  map and the lists.
                  {dir.isDefault && rest[0] ? ` ${rest[0].name} becomes the default.` : ''}
                </span>
                <Button variant="ghost" size="row" onClick={() => setConfirming(null)}>
                  Cancel
                </Button>
                <Button variant="lit" size="row" onClick={() => void remove(dir)}>
                  Remove
                </Button>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
  const addForm = !remote && <AddForm
    open={adding}
    providers={providers.map(({ id, name }) => ({
      id,
      name,
      example: `${claudeDirDisplayPath((dirsOfProvider(dirs, id).find((d) => d.isDefault) ?? dirsOfProvider(dirs, id)[0]).path)}-work`,
    }))}
    onCancel={() => setAdding(false)}
    onAdd={async (draft) => {
      const result = await api.addClaudeDir(draft)
      if ('error' in result) return result.error
      setAdding(false)
      onSaved()
      await reload()
      reloadSessions()
      return null
    }}
  />

  return (
    <div className="flex flex-col gap-3 py-[13px]">
      <div className="max-w-[600px] fs-12 leading-[1.5] text-ink-900/70 [text-wrap:pretty]">
        {remote
          ? `The profiles of ${macName}. Logging in from here opens the sign-in page on this Mac and you paste the code it shows; nothing opens on ${macName}.`
          : grouped
            ? 'A profile is one configuration directory with its own login, settings, MCP servers and history. It belongs to one provider.'
            : 'A profile is one Claude configuration directory with its own login, settings, MCP servers and history, like a browser profile. Orbital watches all of them. Logging in here runs the same browser sign-in as the CLI; Orbital keeps no copy of the account.'}
      </div>

      {grouped ? (
        // Canvas 84e: a card for each provider.
        <>
          {providers.map((p) => (
            <ProfileGroup key={p.id} provider={p.name}>
              {list(dirsOfProvider(dirs, p.id), p)}
            </ProfileGroup>
          ))}
          <div className={adding ? FRAME : ''}>{addForm}</div>
        </>
      ) : (
        <div className={FRAME}>
          {list(dirs)}
          {addForm}
        </div>
      )}

      {!adding && !remote && (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => {
            setEditing(null)
            setConfirming(null)
            setAdding(true)
          }}
        >
          <span aria-hidden className="fs-15 leading-none text-accent">
            +
          </span>
          Add profile
        </Button>
      )}
    </div>
  )

}

/** Why no account can be read for a provider's profiles: there is no program to ask (canvas 84e). */
function unavailable(provider: ApiProvider | undefined, name: string): string | null {
  switch (provider?.status) {
    case 'not_found':
      return `${name} not found`
    case 'too_old':
      return `${name} is too old`
    case 'failed':
      return `${name} did not answer`
    default:
      return null
  }
}

/** The account of a profile whose provider is not Claude, read and logged in to in its row. */
function OtherAccount({ dir, name, provider, machine, active }: {
  dir: ClaudeDirInfo
  name: string
  provider: ApiProvider | undefined
  machine: string | undefined
  active: boolean
}) {
  const why = unavailable(provider, name)
  const { account, actions, error } = useProfileAccount(dir.id, machine, active && why === null)
  if (why !== null) {
    return (
      <ProfileAccount
        account={{ state: 'unavailable', why }}
        onExperimental={machine === undefined ? () => openSettingsSection('experimental', { persist: false }) : undefined}
      />
    )
  }
  const shown = account ?? (dir.account ? { state: 'signed_in' as const, name: dir.account, plan: null } : null)
  return shown ? <ProfileAccount account={shown} actions={account ? actions : {}} error={error} /> : <span className="flex-1" />
}

/** 44a's ⋯ on a row: the four actions, each with its quiet reason when it does not apply. */
function RowMenu({
  entries,
}: {
  entries: Array<{ key: string; label: string; note?: string; disabled?: boolean; onSelect: () => void }>
}) {
  const items: MenuEntry[] = entries.map((entry) => ({
    key: entry.key,
    label: entry.label,
    disabled: entry.disabled,
    onSelect: entry.onSelect,
    body: (
      <span className="flex items-center gap-2">
        <span className="flex-1 font-sans fs-12.5 font-medium">{entry.label}</span>
        {entry.note && (
          <span className="font-mono fs-9.5 tracking-[0.06em] text-ink-900/60">{entry.note}</span>
        )}
      </span>
    ),
  }))
  return (
    <MenuButton
      aria-label="Profile actions"
      entries={items}
      widthPx={220}
      align="right"
      renderTrigger={(props, open) => (
        <button
          {...props}
          type="button"
          aria-label="Profile actions"
          className={[
            'grid h-6 w-7 flex-none place-items-center rounded-[6px] border fs-14 leading-none text-ink-500/80 transition-colors hover:bg-line/10',
            open ? 'border-line/26 bg-line/10' : 'border-transparent bg-transparent',
          ].join(' ')}
        >
          ⋯
        </button>
      )}
    />
  )
}

/** A refused change, said as a sentence where it was made. Not an error banner. */
function Refusal({ refusal }: { refusal: ClaudeDirRefusal | null }) {
  if (!refusal) return null
  return (
    <span role="status" className="fs-12 leading-[1.5] text-ink-200/85">
      {claudeDirRefusalSentence(refusal)}
    </span>
  )
}

/** Opens the folder picker at `from`; null outside the desktop app, which has none. */
function folderPicker(from: string, onPick: (dir: string) => void): (() => void) | null {
  if (!canChooseDirectory()) return null
  return () => {
    pickDirectory(from)
      .then((pick) => {
        if (pick.kind === 'chosen') onPick(pick.path)
        else if (pick.kind === 'unreachable') reportFailure(UNREACHABLE_FOLDER)
      })
      .catch((err: unknown) => reportError(err, 'Could not open the folder picker'))
  }
}

/** 44a's in-row edit: the field, Browse… for a path, and Done. Enter saves; Escape cancels (the list's escape layer). */
function InlineEdit({
  label,
  font,
  initial,
  browse = false,
  onSave,
}: {
  label: string
  font: 'sans' | 'mono'
  initial: string
  browse?: boolean
  /** Resolves with the refusal to show, or null when it went through. */
  onSave: (value: string) => Promise<ClaudeDirRefusal | null>
}) {
  const [value, setValue] = useState(initial)
  const [refusal, setRefusal] = useState<ClaudeDirRefusal | null>(null)
  const [pending, setPending] = useState(false)
  const pickFolder = folderPicker(value, (dir) => {
    setValue(dir)
    setRefusal(null)
  })

  const save = async () => {
    if (pending) return
    setPending(true)
    try {
      setRefusal(await onSave(value.trim()))
    } catch (err) {
      reportError(err, 'Could not save the profile')
    } finally {
      setPending(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void save()
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Input
          aria-label={label}
          font={font}
          size="sm"
          autoFocus
          spellCheck={false}
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            setRefusal(null)
          }}
          onKeyDown={onKeyDown}
          className="min-w-0 max-w-[360px] flex-1"
        />
        {browse && pickFolder && (
          <Button variant="ghost" size="row" onClick={pickFolder}>
            Browse…
          </Button>
        )}
        <Button variant="ghost" size="row" disabled={pending} onClick={() => void save()}>
          Done
        </Button>
      </div>
      <Refusal refusal={refusal} />
    </div>
  )
}

/**
 * 44a's add form at the list's foot: NAME and PATH with Browse…, the note
 * that nothing is copied or changed, Cancel and Add profile. It opens by
 * growing out of the list's last rule.
 */
function AddForm({
  open,
  providers,
  onAdd,
  onCancel,
}: {
  open: boolean
  /** Whose it can be, with a path such as one of theirs has. Asked first, and only with more than one (canvas 84e). */
  providers: ReadonlyArray<{ id: string; name: string; example: string }>
  /** Resolves with the refusal to show, or null when it went through. */
  onAdd: (draft: { name: string; path: string; provider?: string }) => Promise<ClaudeDirRefusal | null>
  onCancel: () => void
}) {
  const [picked, setPicked] = useState<string | null>(null)
  const provider = providers.find((p) => p.id === picked) ?? providers[0]
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [refusal, setRefusal] = useState<ClaudeDirRefusal | null>(null)
  const [pending, setPending] = useState(false)
  const pickFolder = folderPicker(path, (dir) => {
    setPath(dir)
    setRefusal(null)
  })
  const ready = name.trim() !== '' && path.trim() !== ''

  // A closed form starts empty next time.
  useEffect(() => {
    if (open) return
    setPicked(null)
    setName('')
    setPath('')
    setRefusal(null)
  }, [open])

  const add = async () => {
    if (!ready || pending) return
    setPending(true)
    try {
      setRefusal(await onAdd({ name: name.trim(), path: path.trim(), ...(providers.length > 1 ? { provider: provider.id } : {}) }))
    } catch (err) {
      reportError(err, 'Could not add the profile')
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      aria-hidden={!open}
      inert={!open || undefined}
      className="grid motion-reduce:transition-none"
      style={
        {
          gridTemplateRows: open ? '1fr' : '0fr',
          opacity: open ? 1 : 0,
          transition: ADD_FORM_TRANSITION,
          '--add-delay': open ? '.08s' : '0s',
        } as CSSProperties
      }
    >
      <div className="min-h-0 overflow-hidden rounded-b-[11px]">
        <form
          className="flex flex-col gap-2.5 border-t border-line/8 bg-line/3 px-4 py-3.5 transition-transform duration-[360ms] ease-[cubic-bezier(.2,.8,.25,1)] motion-reduce:transition-none"
          style={{ transform: open ? 'translateY(0)' : 'translateY(-8px)' }}
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          {providers.length > 1 && (
            <div className="flex flex-col items-start gap-1.5">
              <span className="font-mono fs-9.5 tracking-[0.16em] text-ink-900/60">PROVIDER</span>
              <Segmented
                label="Provider"
                value={provider.id}
                onChange={(id) => {
                  setPicked(id)
                  setRefusal(null)
                }}
                options={providers.map((p) => ({ value: p.id, label: p.name }))}
              />
            </div>
          )}
          <div className="grid grid-cols-[200px_minmax(0,1fr)_auto] items-end gap-2.5">
            <FieldLabel text="NAME">
              <Input
                aria-label="Profile name"
                size="sm"
                value={name}
                placeholder="e.g. Work"
                onChange={(e) => {
                  setName(e.target.value)
                  setRefusal(null)
                }}
              />
            </FieldLabel>
            <FieldLabel text="PATH">
              <Input
                aria-label="Profile path"
                font="mono"
                size="sm"
                spellCheck={false}
                value={path}
                placeholder={provider.id === DEFAULT_PROVIDER ? '~/.claude-work' : provider.example}
                onChange={(e) => {
                  setPath(e.target.value)
                  setRefusal(null)
                }}
              />
            </FieldLabel>
            {pickFolder ? (
              <Button variant="ghost" size="sm" onClick={pickFolder}>
                Browse…
              </Button>
            ) : (
              <span />
            )}
          </div>
          <Refusal refusal={refusal} />
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 font-mono fs-10 leading-[1.5] text-ink-900/50 [text-wrap:pretty]">
              the account is read from the directory once it’s added · nothing is copied or changed
            </span>
            <Button variant="ghost" size="row" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="lit" size="row" type="submit" disabled={!ready || pending}>
              Add profile
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}

/** 44a's mono kicker over a field of the add form. */
function FieldLabel({ text, children }: { text: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 font-mono fs-9.5 tracking-[0.16em] text-ink-900/60">
      {text}
      {children}
    </label>
  )
}
