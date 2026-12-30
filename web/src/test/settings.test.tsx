import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import { useOrbital, type OrbitalState, type OrbitalUiState } from '../store/store'
import type { OrbitalModel } from '../lib/types'
import { DICTATION_SETTING, type DictationStatus } from '@orbital/shared/dictation'
import { useDictationStatusStore } from '../lib/dictation/status'

// Same shape as `web/src/test/modelcards.test.tsx`'s fixture, so the two
// suites' assumptions about `OrbitalModel` never drift apart.
const MODELS: OrbitalModel[] = [
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5', family: 'Sonnet', version: 'Sonnet 5', shortVersion: 'Sonnet', variant: null, blurb: 'Efficient for routine tasks', contextWindow: 200_000 },
  { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', family: 'Haiku', version: 'Haiku 4.5', shortVersion: 'Haiku', variant: null, blurb: 'Fastest for quick answers', contextWindow: null },
]

vi.mock('../lib/api', async () => (await import('./apiMock')).mockApiModule())

import { api } from '../lib/api'

/**
 * Only one section's rows are mounted at a time, and a fresh store has no
 * remembered section, so every visit here opens on the nav's first row —
 * General. A test for a row anywhere else has to walk the nav first (spec
 * 2026-09-21-settings-sections-design § 1). `hidden: true` because the
 * dialog's scrim is `inert` on the way out and jsdom honours it.
 *
 * Note this is a navigation step, not an assertion: no test here should claim
 * which section a row belongs to. Moving a row between sections is a
 * deliberate act, and a test that fails for it is one that has to be edited
 * every time somebody makes that decision on purpose.
 */
function openSection(
  label: 'General' | 'Sessions' | 'Notifications' | 'Appearance' | 'Tags & rules' | 'Harness' | 'Terminal'
): void {
  fireEvent.click(screen.getByRole('button', { name: label, hidden: true }))
  // A nav click persists the section (`settings_last_section`), so without
  // this every assertion after it would have to account for a PATCH the test
  // is not about. Navigation is setup here, never the thing under test.
  vi.mocked(api.patchSettings).mockClear()
}
import { Settings, initialSection } from '../panels/Settings'
import { DEBOUNCE_MS } from '../panels/settingsRows'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const defaultUi: OrbitalUiState = {
  selectedId: null,
  filterTagIds: [],
  search: '',
  sourceFilter: 'all',
  wsStatus: 'connected',
  dialog: 'settings',
  sidebarCollapsed: false,
  fileViewer: null,
}

function resetStore(
  overrides: Partial<Omit<OrbitalState, 'ui'>> & { ui?: Partial<OrbitalUiState> } = {}
) {
  useOrbital.setState({
    sessions: {},
    order: [],
    tags: [],
    rules: [],
    models: [],
    settings: {
      default_permission_mode: 'acceptEdits',
      default_project_dir: '',
      confirm_before_clear: 'true',
    },
    transcripts: {},
    historyLoaded: {},
    toast: null,
    ...overrides,
    ui: { ...defaultUi, ...overrides.ui },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.patchSettings).mockResolvedValue({ ok: true })
  // Back to the mock's own default (resolves with nothing: gh unknown).
  vi.mocked(api.ghStatus).mockReset()
})

/** `resetStore` + render, for the model-preference tests below where every
 * case supplies its own `settings`/`models` overrides. */
function renderSettings(
  overrides: Partial<Omit<OrbitalState, 'ui'>> & { ui?: Partial<OrbitalUiState> } = {}
) {
  resetStore(overrides)
  return render(<Settings open onClose={vi.fn()} />)
}

describe('Settings', () => {
  it('renders nothing when closed', () => {
    resetStore()
    const { container } = render(<Settings open={false} onClose={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('patches the default permission mode when a mode card is clicked', async () => {
    resetStore()
    render(<Settings open onClose={vi.fn()} />)
    openSection('Sessions')

    fireEvent.click(screen.getByRole('radio', { name: 'plan' }))

    await waitFor(() =>
      expect(api.patchSettings).toHaveBeenCalledWith({ default_permission_mode: 'plan' })
    )
    expect(useOrbital.getState().settings.default_permission_mode).toBe('plan')
  })

  it('debounces the default project directory field before patching', async () => {
    resetStore()
    render(<Settings open onClose={vi.fn()} />)
    openSection('Sessions')

    const field = screen.getByLabelText(/default project directory/i)
    fireEvent.change(field, { target: { value: '/home/tomin/w' } })
    fireEvent.change(field, { target: { value: '/home/tomin/work' } })

    expect(api.patchSettings).not.toHaveBeenCalled()
    await waitFor(
      () => expect(api.patchSettings).toHaveBeenCalledWith({ default_project_dir: '/home/tomin/work' }),
      { timeout: 1000 }
    )
    expect(api.patchSettings).toHaveBeenCalledTimes(1)
    expect(useOrbital.getState().settings.default_project_dir).toBe('/home/tomin/work')
  })

  it('saves a draft still waiting on its debounce when the dialog closes', async () => {
    resetStore()
    const onClose = vi.fn()
    const { rerender } = render(<Settings open onClose={onClose} />)
    openSection('Sessions')

    fireEvent.change(screen.getByLabelText(/default project directory/i), { target: { value: '/home/tomin/work' } })
    expect(api.patchSettings).not.toHaveBeenCalled()
    rerender(<Settings open={false} onClose={onClose} />)

    expect(api.patchSettings).toHaveBeenCalledWith({ default_project_dir: '/home/tomin/work' })
    await sleep(DEBOUNCE_MS + 100)
    expect(api.patchSettings).toHaveBeenCalledTimes(1)
  })

  it('saves nothing on close for a draft typed back to the saved value', async () => {
    resetStore()
    const onClose = vi.fn()
    const { rerender } = render(<Settings open onClose={onClose} />)
    openSection('Sessions')

    const field = screen.getByLabelText(/default project directory/i)
    fireEvent.change(field, { target: { value: '/home/tomin/work' } })
    fireEvent.change(field, { target: { value: '' } })
    rerender(<Settings open={false} onClose={onClose} />)

    await sleep(DEBOUNCE_MS + 100)
    expect(api.patchSettings).not.toHaveBeenCalled()
  })

  // Spec 2026-09-16-electron-wrapper-design § 3: empty means autodetect, so an
  // emptied field has to reach the server as '' rather than be skipped.
  it('debounces the Claude Code executable field before patching', async () => {
    resetStore({ settings: { claude_executable_path: '/opt/homebrew/bin/claude' } })
    render(<Settings open onClose={vi.fn()} />)
    openSection('General')

    const field = screen.getByLabelText(/claude code executable/i)
    expect(field).toHaveValue('/opt/homebrew/bin/claude')
    fireEvent.change(field, { target: { value: '/usr/local/bin/cla' } })
    fireEvent.change(field, { target: { value: '' } })

    expect(api.patchSettings).not.toHaveBeenCalled()
    await waitFor(
      () => expect(api.patchSettings).toHaveBeenCalledWith({ claude_executable_path: '' }),
      { timeout: 1000 }
    )
    expect(api.patchSettings).toHaveBeenCalledTimes(1)
    expect(useOrbital.getState().settings.claude_executable_path).toBe('')
  })

  // canvas `Feature - Header gauges` 11c. The setting is per install, so it
  // is stored and read like every other appearance preference.
  it('patches the header stats mode, with the bar pressed by default', async () => {
    resetStore()
    render(<Settings open onClose={vi.fn()} />)
    openSection('Appearance')

    const group = screen.getByRole('group', { name: 'Session stats in the header' })
    const [bar, button] = within(group).getAllByRole('button')
    expect(bar).toHaveAttribute('aria-pressed', 'true')
    expect(button).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(button)

    await waitFor(() =>
      expect(api.patchSettings).toHaveBeenCalledWith({ header_session_stats: 'button' })
    )
    expect(useOrbital.getState().settings.header_session_stats).toBe('button')
    expect(within(group).getAllByRole('button')[1]).toHaveAttribute('aria-pressed', 'true')
  })

  // canvas `Feature - Branch status` 1g: without a usable gh the PR switch is
  // drawn off and disabled with the reason under it — and the stored choice is
  // left alone, so it comes back once gh works.
  it.each([
    ['missing', 'gh is not installed'],
    ['logged_out', 'gh is not logged in'],
  ] as const)('disables the PR switch when gh is %s, keeping the stored choice', async (status, reason) => {
    resetStore({ settings: { header_pull_request: 'true' } })
    vi.mocked(api.ghStatus).mockResolvedValue({ status })
    render(<Settings open onClose={vi.fn()} />)
    openSection('Appearance')

    const toggle = screen.getByRole('switch', { name: 'Pull request in the header' })
    await waitFor(() => expect(toggle).toBeDisabled())
    expect(toggle).not.toBeChecked()
    // The line folds open a commit after the switch turns off (`ui/Collapse`).
    expect(await screen.findByText(reason)).toBeInTheDocument()
    expect(api.patchSettings).not.toHaveBeenCalled()
    expect(useOrbital.getState().settings.header_pull_request).toBe('true')
  })

  // canvas `Feature - Feedback` 61c: the line names the command and runs it
  // in an Orbital session; after that it says where it runs and leads there.
  it('runs the command in an Orbital session and leads to it', async () => {
    const launchSession = vi.fn(async () => 'session-gh')
    const select = vi.fn(async () => {})
    const actions = { launchSession: useOrbital.getState().launchSession, select: useOrbital.getState().select }
    onTestFinished(() => useOrbital.setState(actions))
    resetStore()
    useOrbital.setState({ launchSession, select })
    vi.mocked(api.ghStatus).mockResolvedValue({ status: 'missing', brew: true })
    vi.mocked(api.renameSession).mockResolvedValue({ ok: true })
    const onClose = vi.fn()
    render(<Settings open onClose={onClose} />)
    openSection('Appearance')

    fireEvent.click(await screen.findByRole('button', { name: 'Run in Orbital' }))
    await screen.findByText(/This row checks again when Settings is back in focus/)
    expect(launchSession).toHaveBeenCalledWith(expect.objectContaining({ cwd: '~' }))
    expect(api.renameSession).toHaveBeenCalledWith('session-gh', 'Install gh')

    fireEvent.click(screen.getByRole('button', { name: 'Open the session ›' }))
    expect(onClose).toHaveBeenCalled()
    expect(select).toHaveBeenCalledWith('session-gh')
  })

  it('draws the stored PR choice once gh is ready, and patches it', async () => {
    resetStore({ settings: { header_pull_request: 'true' } })
    vi.mocked(api.ghStatus).mockResolvedValue({ status: 'ready' })
    render(<Settings open onClose={vi.fn()} />)
    openSection('Appearance')

    const toggle = screen.getByRole('switch', { name: 'Pull request in the header' })
    await waitFor(() => expect(api.ghStatus).toHaveBeenCalled())
    expect(toggle).toBeEnabled()
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ header_pull_request: 'false' }))
  })

  it('patches the line changes mode, off by default', async () => {
    resetStore()
    render(<Settings open onClose={vi.fn()} />)
    openSection('Appearance')

    const group = screen.getByRole('group', { name: 'Line changes in the header' })
    expect(within(group).getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(within(group).getByRole('button', { name: 'Split' }))

    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ header_line_changes: 'split' }))
    expect(useOrbital.getState().settings.header_line_changes).toBe('split')
  })

  it('patches confirm-before-clear when the toggle is clicked', async () => {
    resetStore()
    render(<Settings open onClose={vi.fn()} />)
    openSection('Sessions')

    fireEvent.click(screen.getByRole('switch', { name: /confirm before clear/i }))

    await waitFor(() =>
      expect(api.patchSettings).toHaveBeenCalledWith({ confirm_before_clear: 'false' })
    )
    expect(useOrbital.getState().settings.confirm_before_clear).toBe('false')
  })

  it('does not update the store when patchSettings rejects', async () => {
    vi.mocked(api.patchSettings).mockRejectedValue(new Error('settings unreachable'))
    resetStore()
    render(<Settings open onClose={vi.fn()} />)
    openSection('Sessions')

    fireEvent.click(screen.getByRole('radio', { name: 'plan' }))

    await waitFor(() =>
      expect(useOrbital.getState().toast).toMatchObject({ kind: 'error', message: 'settings unreachable' })
    )
    expect(useOrbital.getState().settings.default_permission_mode).toBe('acceptEdits')
  })

  it('closes on Escape', () => {
    const onClose = vi.fn()
    resetStore()
    render(<Settings open onClose={onClose} />)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Canvas 1h structure
// ---------------------------------------------------------------------------

describe('Settings — canvas 1h structure', () => {
  it('renders the claude-code version line only once the server reports one', () => {
    resetStore()
    const { rerender } = render(<Settings open onClose={vi.fn()} />)
    expect(screen.queryByText(/claude-code/)).not.toBeInTheDocument()

    act(() =>
      resetStore({
        settings: { claude_code_version: '1.9.0' },
      })
    )
    rerender(<Settings open onClose={vi.fn()} />)
    expect(screen.getByText('claude-code 1.9.0')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Model preferences (canvas 4c)
// ---------------------------------------------------------------------------

describe('Settings — model preferences (canvas 4c)', () => {
  it('shows the default model and saves a change', async () => {
    renderSettings({ settings: { default_model: 'sonnet' }, models: MODELS })
    openSection('Sessions')
    expect(screen.getByRole('radio', { name: 'Sonnet' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('radio', { name: 'Haiku' }))
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ default_model: 'haiku' }))
  })

  it('saves an Other id as the default only once it validates', async () => {
    renderSettings({ settings: { default_model: 'sonnet' }, models: MODELS })
    openSection('Sessions')
    vi.mocked(api.validateModel).mockResolvedValueOnce({ ok: false, model: 'claude-nope', reason: 'no such model' })
    fireEvent.click(screen.getByRole('radio', { name: 'Other' }))
    expect(screen.getByRole('radio', { name: 'Sonnet' })).toHaveAttribute('aria-checked', 'false')
    const field = screen.getByLabelText('Model id')
    fireEvent.change(field, { target: { value: 'claude-nope' } })
    fireEvent.blur(field)
    await waitFor(() => expect(screen.getByText('no such model')).toBeInTheDocument())
    expect(api.patchSettings).not.toHaveBeenCalled()

    vi.mocked(api.validateModel).mockResolvedValueOnce({
      ok: true,
      model: 'claude-opus-4-6',
      resolvedModel: 'claude-opus-4-6',
      contextWindow: null,
    })
    fireEvent.change(field, { target: { value: 'claude-opus-4-6' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ default_model: 'claude-opus-4-6' }))
  })

  it('shows a stored default the catalog does not list as Other, already trusted', () => {
    renderSettings({ settings: { default_model: 'claude-opus-4-6' }, models: MODELS })
    openSection('Sessions')
    expect(screen.getByRole('radio', { name: 'Other' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByLabelText('Model id')).toHaveValue('claude-opus-4-6')
    expect(api.validateModel).not.toHaveBeenCalled()
  })

  it('toggles remembering the model per project', async () => {
    renderSettings({ settings: { remember_model_per_project: 'true' }, models: MODELS })
    openSection('Sessions')
    fireEvent.click(screen.getByLabelText('Remember last model per project'))
    await waitFor(() =>
      expect(api.patchSettings).toHaveBeenCalledWith({ remember_model_per_project: 'false' })
    )
  })

  it('toggles the model name under the planet label', async () => {
    renderSettings({ settings: { map_show_model: 'true' }, models: MODELS })
    openSection('Appearance')
    fireEvent.click(screen.getByRole('switch', { name: /Model name under planet label/ }))
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ map_show_model: 'false' }))
  })

  it('says so when the catalog is empty', () => {
    renderSettings({ settings: {}, models: [] })
    openSection('Sessions')
    expect(screen.getByText(/could not be read/i)).toBeInTheDocument()
  })

  it('names the selected default model, upper-cased, in the sample chip beside the map toggle', () => {
    renderSettings({ settings: { default_model: 'sonnet' }, models: MODELS })
    openSection('Appearance')
    expect(screen.getByTestId('map-model-sample')).toHaveTextContent('SONNET')
  })

  // The two negatives below anchor on the toggle first. Without it they would
  // also pass with the whole row unmounted, which is exactly what happens on
  // any section but Appearance — an assertion that cannot fail is not a test.
  it('hides the sample chip when the catalog is empty', () => {
    renderSettings({ settings: { default_model: 'sonnet' }, models: [] })
    openSection('Appearance')
    expect(screen.getByRole('switch', { name: /Model name under planet label/ })).toBeInTheDocument()
    expect(screen.queryByTestId('map-model-sample')).not.toBeInTheDocument()
  })

  it('hides the sample chip when the default matches no catalog row', () => {
    renderSettings({ settings: { default_model: 'gpt-5' }, models: MODELS })
    openSection('Appearance')
    expect(screen.getByRole('switch', { name: /Model name under planet label/ })).toBeInTheDocument()
    expect(screen.queryByTestId('map-model-sample')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Which section a visit opens on (spec 2026-09-21-settings-sections-design § 1)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// General's read-only rows (spec 2026-09-21-settings-sections-design § 4)
// ---------------------------------------------------------------------------

describe('Settings — General', () => {
  const HEALTH = {
    app: 'orbital',
    billing: 'subscription' as const,
    paths: { claudeDirs: [{ id: 1, path: '/Users/x/.claude' }], dataDir: '/data', dbPath: '/data/index.db' },
  }

  it('reports the paths and billing the server actually started with', async () => {
    vi.mocked(api.getHealth).mockResolvedValue(HEALTH)
    resetStore()
    render(<Settings open onClose={vi.fn()} />)

    expect(await screen.findByTestId('billing-mode')).toHaveTextContent('Claude subscription')
    expect(screen.getByText('/data/index.db')).toBeInTheDocument()
  })

  it('names the API key when that is what is paying', async () => {
    vi.mocked(api.getHealth).mockResolvedValue({ ...HEALTH, billing: 'api-key' })
    resetStore()
    render(<Settings open onClose={vi.fn()} />)
    expect(await screen.findByTestId('billing-mode')).toHaveTextContent('API key')
  })

  /**
   * The branch that matters. These rows state where your data lives and who
   * is being charged; a placeholder shown while the fetch is in flight or
   * after it failed could be read as a real path or a real billing mode, so
   * the rows do not draw at all. The editable row above them still must.
   */
  it('draws no path or billing row when the server did not answer', async () => {
    vi.mocked(api.getHealth).mockRejectedValue(new Error('server down'))
    resetStore()
    render(<Settings open onClose={vi.fn()} />)

    // The section itself is there and still usable...
    expect(screen.getByLabelText('Claude Code executable')).toBeInTheDocument()
    // ...but nothing claims to know a path or a billing mode.
    await waitFor(() => expect(api.getHealth).toHaveBeenCalled())
    expect(screen.queryByTestId('billing-mode')).not.toBeInTheDocument()
    expect(screen.queryByText(/index\.db/)).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Profiles, once Claude directories (spec 2026-10-04-multiple-claude-directories-design § 1)
// ---------------------------------------------------------------------------

// A section that holds a feature's switch: the switch is always there, the
// feature's own content only while it is on.
describe('Settings — a feature behind its own switch', () => {
  it('shows the terminal\'s settings only once Terminal is on', () => {
    resetStore()
    const { rerender } = render(<Settings open onClose={vi.fn()} />)
    openSection('Terminal')
    fireEvent.click(screen.getByRole('switch', { name: 'Terminal', hidden: true }))
    expect(api.patchSettings).toHaveBeenCalledWith({ terminal_enabled: 'true' })
    expect(screen.queryByText('Terminal placement')).toBeNull()

    act(() => useOrbital.setState((s) => ({ settings: { ...s.settings, terminal_enabled: 'true' } })))
    rerender(<Settings open onClose={vi.fn()} />)
    expect(screen.getByText('Terminal placement')).toBeInTheDocument()
  })

  it('reads the harness templates only once Harness is on', async () => {
    vi.mocked(api.listHarnessTemplates).mockResolvedValue({ templates: [] })
    vi.mocked(api.listHarnessProjects).mockResolvedValue({ projects: [] })
    resetStore()
    const { rerender } = render(<Settings open onClose={vi.fn()} />)
    openSection('Harness')
    expect(screen.getByRole('switch', { name: 'Harness', hidden: true })).toBeInTheDocument()
    expect(api.listHarnessTemplates).not.toHaveBeenCalled()

    act(() => useOrbital.setState((s) => ({ settings: { ...s.settings, harness_enabled: 'true' } })))
    rerender(<Settings open onClose={vi.fn()} />)
    await waitFor(() => expect(api.listHarnessTemplates).toHaveBeenCalled())
  })
})

describe('Settings — Profiles', () => {
  // The tests swap the store's `loadSessions` for a spy; the rest of the file needs the real one.
  const realLoadSessions = useOrbital.getState().loadSessions
  afterEach(() => useOrbital.setState({ loadSessions: realLoadSessions }))

  const PERSONAL = {
    id: 1, name: 'Personal', path: '/Users/x/.claude', overriddenByEnv: false,
    isDefault: true, exists: true, account: null,
  }

  async function addDirectory(name: string, path: string) {
    fireEvent.click(await screen.findByRole('button', { name: 'Add profile' }))
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: name } })
    fireEvent.change(screen.getByLabelText('Profile path'), { target: { value: path } })
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
  }

  /**
   * The server indexes a new directory's sessions without pushing them, so
   * the list has to be read again or they stay off the map until a reload.
   */
  it('reads the sessions again once a directory is added', async () => {
    const loadSessions = vi.fn(async () => null)
    resetStore({ settings: { settings_last_section: 'profiles' } })
    useOrbital.setState({ loadSessions })
    vi.mocked(api.listClaudeDirs).mockResolvedValue([PERSONAL])
    vi.mocked(api.addClaudeDir).mockResolvedValue({
      claudeDir: { ...PERSONAL, id: 2, name: 'Work', path: '/Users/x/.claude-work', isDefault: false },
    })
    render(<Settings open onClose={vi.fn()} />)

    await addDirectory('Work', '~/.claude-work')

    await waitFor(() => expect(loadSessions).toHaveBeenCalled())
    expect(api.addClaudeDir).toHaveBeenCalledWith({ name: 'Work', path: '~/.claude-work' })
  })

  it('says why a path was refused, and reads nothing again', async () => {
    const loadSessions = vi.fn(async () => null)
    resetStore({ settings: { settings_last_section: 'profiles' } })
    useOrbital.setState({ loadSessions })
    vi.mocked(api.listClaudeDirs).mockResolvedValue([PERSONAL])
    vi.mocked(api.addClaudeDir).mockResolvedValue({ error: 'no_such_directory' })
    render(<Settings open onClose={vi.fn()} />)

    await addDirectory('Work', '/nowhere')

    expect(await screen.findByText('There is no directory at that path.')).toBeInTheDocument()
    expect(loadSessions).not.toHaveBeenCalled()
  })
})

describe('Settings — retention', () => {
  function chooseRetention(label: string | RegExp) {
    fireEvent.click(screen.getByRole('combobox', { name: /delete sessions older than/i }))
    fireEvent.click(screen.getByRole('option', { name: label }))
  }

  /**
   * The row deletes, so nothing is saved until the count has been shown and
   * accepted. Saving first and warning after would be the wrong order for
   * the one destructive control in the dialog.
   */
  it('asks before saving, naming the number it would take', async () => {
    vi.mocked(api.previewRetention).mockResolvedValue({ count: 12 })
    resetStore()
    render(<Settings open onClose={vi.fn()} />)

    chooseRetention('30 days')

    const confirm = await screen.findByTestId('retention-confirm')
    expect(confirm).toHaveTextContent('12 sessions')
    expect(api.patchSettings).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'DELETE' }))
    await waitFor(() =>
      expect(api.patchSettings).toHaveBeenCalledWith({ delete_sessions_older_than_days: '30' }),
    )
  })

  it('saves nothing when the confirmation is declined', async () => {
    vi.mocked(api.previewRetention).mockResolvedValue({ count: 12 })
    resetStore()
    render(<Settings open onClose={vi.fn()} />)

    chooseRetention('30 days')
    fireEvent.click(await screen.findByRole('button', { name: 'CANCEL' }))

    expect(screen.queryByTestId('retention-confirm')).not.toBeInTheDocument()
    expect(api.patchSettings).not.toHaveBeenCalled()
  })

  // Turning it off destroys nothing, and neither does a policy that would
  // take nothing — asking in either case is a dialog for its own sake.
  it('saves straight away when there is nothing to warn about', async () => {
    vi.mocked(api.previewRetention).mockResolvedValue({ count: 0 })
    resetStore({ settings: { delete_sessions_older_than_days: '30' } })
    render(<Settings open onClose={vi.fn()} />)

    chooseRetention(/never/i)
    await waitFor(() =>
      expect(api.patchSettings).toHaveBeenCalledWith({ delete_sessions_older_than_days: 'never' }),
    )
    expect(screen.queryByTestId('retention-confirm')).not.toBeInTheDocument()
    expect(api.previewRetention).not.toHaveBeenCalled() // 'never' needs no count

    vi.mocked(api.patchSettings).mockClear()
    chooseRetention('90 days')
    await waitFor(() =>
      expect(api.patchSettings).toHaveBeenCalledWith({ delete_sessions_older_than_days: '90' }),
    )
    expect(screen.queryByTestId('retention-confirm')).not.toBeInTheDocument()
  })

  /**
   * Failing open — saving without asking — would be the wrong way round for
   * a destructive setting, and failing closed would make the row unusable
   * whenever the server is busy. So it still asks, and says it cannot count.
   */
  it('still asks, without a number, when the count cannot be fetched', async () => {
    vi.mocked(api.previewRetention).mockRejectedValue(new Error('server down'))
    resetStore()
    render(<Settings open onClose={vi.fn()} />)

    chooseRetention('30 days')

    expect(await screen.findByTestId('retention-confirm')).toHaveTextContent(/could not count/i)
    expect(api.patchSettings).not.toHaveBeenCalled()
  })

  it('shows Never for a stored value it does not offer', () => {
    resetStore({ settings: { delete_sessions_older_than_days: '7' } })
    render(<Settings open onClose={vi.fn()} />)
    expect(screen.getByRole('combobox', { name: /delete sessions older than/i })).toHaveTextContent(
      /never/i,
    )
  })
})

describe('Settings — remembered section', () => {
  it('opens on the nav\'s first row when nothing is stored', () => {
    expect(initialSection({})).toBe('general')
  })

  it('resumes the stored section', () => {
    expect(initialSection({ settings_last_section: 'appearance' })).toBe('appearance')
  })

  // The cases that must not strand the user on a blank page: a key from a
  // future build, and junk. (A section disabled after it was stored takes the
  // same path, but no nav row is disabled today to exercise it with.)
  it('falls back for an unknown or empty stored section', () => {
    expect(initialSection({ settings_last_section: 'telemetry' })).toBe('general')
    expect(initialSection({ settings_last_section: '' })).toBe('general')
  })

  // Settings → Mobile became Settings → Devices: a visit stored before keeps its place.
  it('opens Devices for a stored visit to Mobile', () => {
    expect(initialSection({ settings_last_section: 'mobile' })).toBe('devices')
  })

  // Harness and Terminal hold their own switches, so they are listed with them off.
  it('resumes Harness and Terminal whether or not they are switched on', () => {
    expect(initialSection({ settings_last_section: 'terminal' })).toBe('terminal')
    expect(initialSection({ settings_last_section: 'harness' })).toBe('harness')
  })

  // Labs holds the progress list everywhere.
  it('resumes Labs', () => {
    expect(initialSection({ settings_last_section: 'labs' })).toBe('labs')
  })

  it('closes on a click outside, but not on a press that began inside', () => {
    resetStore()
    const onClose = vi.fn()
    const { container } = render(<Settings open onClose={onClose} />)
    const scrim = container.querySelector('[data-state]')!
    fireEvent.pointerDown(screen.getByRole('navigation', { name: 'Settings sections', hidden: true }), { button: 0 })
    fireEvent.click(scrim)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(scrim, { button: 0 })
    fireEvent.click(scrim)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a click outside closes an open menu first, and Settings with the next one', async () => {
    resetStore()
    const onClose = vi.fn()
    const { container } = render(<Settings open onClose={onClose} />)
    const scrim = container.querySelector('[data-state]')!
    const press = async () => {
      await act(async () => {
        fireEvent.pointerDown(scrim, { button: 0 })
      })
      await act(async () => {
        fireEvent.mouseDown(scrim)
      })
      fireEvent.click(scrim)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback', hidden: true }))
    expect(await screen.findByText('Something broke')).toBeTruthy()
    await press()
    await waitFor(() => expect(screen.queryByText('Something broke')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    await press()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // Labs features with their own section: gone with the switch, so a stored visit is not left on it.
  it('resumes Dictation only while it is on and this Mac can dictate', () => {
    const stored = { settings_last_section: 'dictation', [DICTATION_SETTING.enabled]: 'true' }
    expect(initialSection({ settings_last_section: 'dictation' })).toBe('general')
    expect(initialSection(stored)).toBe('dictation')
    useDictationStatusStore.setState({ status: { available: false } as DictationStatus })
    try {
      expect(initialSection(stored)).toBe('general')
    } finally {
      useDictationStatusStore.setState({ status: null })
    }
  })

  it('resumes Experimental only while it is unlocked', () => {
    expect(initialSection({ settings_last_section: 'experimental' })).toBe('general')
    expect(
      initialSection({ settings_last_section: 'experimental', experimental_unlocked: 'true' }),
    ).toBe('experimental')
  })

  it('remembers a section across a close and reopen, without claiming a save', async () => {
    resetStore()
    const { rerender } = render(<Settings open onClose={vi.fn()} />)
    // Shortcuts shipped as a real section, not a nav placeholder.
    expect(screen.getByRole('button', { name: 'Shortcuts', hidden: true })).not.toBeDisabled()
    openSection('Appearance')
    expect(screen.getByLabelText(/default planet size/i)).toBeInTheDocument()
    // Navigation is not a preference change, so the header must stay quiet.
    expect(screen.queryByTestId('save-status')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(useOrbital.getState().settings.settings_last_section).toBe('appearance')
    )

    rerender(<Settings open={false} onClose={vi.fn()} />)
    rerender(<Settings open onClose={vi.fn()} />)
    expect(screen.getByLabelText(/default planet size/i)).toBeInTheDocument()
  })
})

describe('Settings — Appearance (canvas 5a)', () => {
  function openAppearance() {
    openSection('Appearance')
  }

  it('is reachable from the nav and shows the planet-size slider with its readout', () => {
    renderSettings()
    openAppearance()

    expect(screen.getByLabelText(/default planet size/i)).toBeInTheDocument()
    // '1.00×' is both the readout and the middle tick label under the track.
    expect(screen.getAllByText('1.00×').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('default')).toBeInTheDocument()
  })

  it('slider change updates the store immediately (live map) and PATCHes debounced', async () => {
    renderSettings({ settings: { planet_scale: '1' } })
    openAppearance()

    const slider = screen.getByLabelText(/default planet size/i)
    fireEvent.change(slider, { target: { value: '110' } })
    fireEvent.change(slider, { target: { value: '115' } })

    // Immediate: the map behind the dialog rescales live, no Apply.
    expect(useOrbital.getState().settings.planet_scale).toBe('1.15')
    expect(screen.getByText('1.15×')).toBeInTheDocument()
    expect(screen.getByText('larger bodies · fewer per screen')).toBeInTheDocument()
    // Persisted once, debounced — not per drag step.
    expect(api.patchSettings).not.toHaveBeenCalled()
    await waitFor(
      () => expect(api.patchSettings).toHaveBeenCalledWith({ planet_scale: '1.15' }),
      { timeout: 1000 }
    )
    expect(api.patchSettings).toHaveBeenCalledTimes(1)
  })

  it('shows the denser-map note below 1.00×', () => {
    renderSettings({ settings: { planet_scale: '0.85' } })
    openAppearance()
    expect(screen.getByText('0.85×')).toBeInTheDocument()
    expect(screen.getByText('denser map')).toBeInTheDocument()
  })

  it('RESET returns to 1.00×', async () => {
    renderSettings({ settings: { planet_scale: '1.3' } })
    openAppearance()

    fireEvent.click(screen.getByRole('button', { name: 'RESET', hidden: true }))

    expect(useOrbital.getState().settings.planet_scale).toBe('1')
    await waitFor(() => expect(api.patchSettings).toHaveBeenCalledWith({ planet_scale: '1' }))
  })

  it('the labels toggle PATCHes map_scale_labels', async () => {
    renderSettings({ settings: { map_scale_labels: 'false' } })
    openAppearance()

    fireEvent.click(screen.getByRole('switch', { name: /scale labels with bodies/i, hidden: true }))

    await waitFor(() =>
      expect(api.patchSettings).toHaveBeenCalledWith({ map_scale_labels: 'true' })
    )
    expect(useOrbital.getState().settings.map_scale_labels).toBe('true')
  })
})
