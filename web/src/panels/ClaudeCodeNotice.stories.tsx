import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  CLAUDE_CODE_CHECKED_AT_KEY, CLAUDE_CODE_CHECK_FAILED_KEY, CLAUDE_CODE_COMMAND_KEY, CLAUDE_CODE_INSTALL_KEY,
  CLAUDE_CODE_NEWER_KEY, CLAUDE_CODE_VERSION_KEY,
} from '../lib/claudeCodeUpdate'
import { useMapNotices } from '../store/mapNotices'
import { useOrbital } from '../store/store'
import { MapNoticeHost } from '../ui/MapNoticeHost'
import { SettingsVersions } from './ClaudeCodeFoot'
import { useClaudeCodeUpdateNotice } from './ClaudeCodeNotice'

/** What the server wrote to settings, as this window holds it. */
function found(values: { installed?: string; newer?: string; command?: string; install?: string; failed?: boolean }) {
  return () => {
    useOrbital.setState({
      settingsLoaded: true,
      settings: {
        [CLAUDE_CODE_VERSION_KEY]: values.installed ?? '2.1.332',
        [CLAUDE_CODE_NEWER_KEY]: values.newer ?? '2.1.358',
        [CLAUDE_CODE_COMMAND_KEY]: values.command ?? 'brew upgrade --cask claude-code@latest',
        [CLAUDE_CODE_INSTALL_KEY]: values.install ?? 'brew',
        [CLAUDE_CODE_CHECKED_AT_KEY]: String(Date.now() - (values.failed ? 20 * 3_600_000 : 600_000)),
        [CLAUDE_CODE_CHECK_FAILED_KEY]: values.failed ? 'true' : '',
      },
    })
    return () => {
      useOrbital.setState({ settings: {} })
      useMapNotices.setState({ queue: [] })
    }
  }
}

/**
 * The CLAUDE CODE message in the map's notice slot, queued by the hook `App`
 * mounts, over the Settings sidebar's foot for the same state. Copy command
 * and Done work; "updated while showing" is the Installed button.
 */
function ClaudeCodeUpdateDemo({ foot = '230px' }: { foot?: string }) {
  useClaudeCodeUpdateNotice()
  const installed = () =>
    useOrbital.setState((s) => ({
      settings: {
        ...s.settings,
        [CLAUDE_CODE_VERSION_KEY]: s.settings[CLAUDE_CODE_NEWER_KEY] || s.settings[CLAUDE_CODE_VERSION_KEY],
        [CLAUDE_CODE_NEWER_KEY]: '',
      },
    }))
  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="relative h-[300px] w-full">
        <MapNoticeHost inWindow />
      </div>
      <div className="flex items-end gap-6">
        <div style={{ width: foot }} className="rounded-[12px] border border-line/16 bg-panel">
          <SettingsVersions orbitalVersion="0.54.1" />
        </div>
        <button type="button" onClick={installed} className="font-mono fs-10 text-ink-900/60 underline">
          Claude Code gets updated
        </button>
      </div>
    </div>
  )
}

const meta = {
  title: 'Panels/ClaudeCodeNotice',
  component: ClaudeCodeUpdateDemo,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ClaudeCodeUpdateDemo>
export default meta

type Story = StoryObj<typeof meta>

/** 82b AVAILABLE · HOMEBREW: both versions, the command, one action; × skips this version. */
export const Homebrew: Story = { beforeEach: found({}) }

/** 82b NATIVE INSTALLER: the shortest command. */
export const NativeInstaller: Story = { beforeEach: found({ command: 'claude update', install: 'native' }) }

/** 82b A LONG COMMAND: wraps at spaces inside the box, nothing cut. */
export const LongCommand: Story = {
  beforeEach: found({
    command: 'npm install --global --prefix ~/.local/share/npm-global @anthropic-ai/claude-code@latest',
    install: 'npm',
  }),
}

/** 82b INSTALL METHOD UNKNOWN: no command, the setup page as the action. */
export const MethodUnknown: Story = { beforeEach: found({ command: '', install: 'unknown' }) }

/** 82c UP TO DATE: no message, and the foot says latest. */
export const UpToDate: Story = { beforeEach: found({ installed: '2.1.358', newer: '' }) }

/** 82c CHECK FAILED · NEWER KNOWN: what was last known stays, with the time of the last check that worked. */
export const CheckFailed: Story = { beforeEach: found({ failed: true }) }

/** 82c NARROWEST: the foot in the 190 px sidebar, the long command wrapped. */
export const NarrowestSidebar: Story = {
  args: { foot: '190px' },
  beforeEach: found({
    command: 'npm install --global --prefix ~/.local/share/npm-global @anthropic-ai/claude-code@latest',
    install: 'npm',
  }),
}
