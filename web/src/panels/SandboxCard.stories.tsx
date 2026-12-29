import type { Meta, StoryObj } from '@storybook/react-vite'
import { BILLING } from '../../../site/demo/fake/fixtures'
import type { PendingVerdictDecision } from '../lib/types'
import { useOrbital } from '../store/store'
import { SandboxCard } from './SandboxCard'

const FOLDER = '/Users/demo/work/web'

const COMMAND: PendingVerdictDecision = {
  id: 'ask-command',
  kind: 'permission',
  toolName: 'exec_command',
  action: { kind: 'shell' },
  input: { command: 'curl -s status.acme.com/api', cwd: FOLDER },
  createdAt: Date.now(),
  offersSession: true,
  crossing: { kind: 'network', folder: FOLDER, reason: 'Checking whether checkout is still degraded.' },
}

const FILE = '/Users/demo/.config/fish/config.fish'
const OUTSIDE: PendingVerdictDecision = {
  id: 'ask-file',
  kind: 'permission',
  toolName: 'apply_patch',
  action: { kind: 'edit', change: 'patch', path: FILE },
  input: { path: FILE, diff: '@@ -1,2 +1,4 @@\n set -x EDITOR vim\n+set -x PNPM_HOME ~/.pnpm\n+fish_add_path $PNPM_HOME\n alias g git\n' },
  createdAt: Date.now(),
  offersSession: true,
  crossing: { kind: 'outsideFolder', folder: FOLDER, reason: null, files: [{ path: FILE, outside: true, added: 2, removed: null }] },
}

const meta = {
  title: 'Panels/SandboxCard',
  component: SandboxCard,
  args: { sessionId: BILLING.id, decision: COMMAND, answerable: true },
  beforeEach: () => {
    const before = useOrbital.getState()
    useOrbital.setState({
      sessions: { [BILLING.id]: { ...BILLING, provider: 'codex', providerName: 'Codex' } },
      settings: { ...before.settings, transcript_expand_diff_on_permission: 'false' },
    })
    return () => useOrbital.setState(before, true)
  },
  render: (args) => (
    <div className="w-[406px]">
      <SandboxCard {...args} />
    </div>
  ),
} satisfies Meta<typeof SandboxCard>
export default meta

type Story = StoryObj<typeof meta>

/** What crosses the sandbox and the agent's own reason; a yes for once or for the session. */
export const Command: Story = {}

/** The provider offers no yes for the session here. */
export const OnceOnly: Story = { args: { decision: { ...COMMAND, offersSession: undefined } } }

/** Nothing is known but that the agent wants out. */
export const NoReason: Story = {
  args: { decision: { ...COMMAND, crossing: { kind: 'other', folder: FOLDER, reason: null } } },
}

/** A file outside the session's folder; the diff opens from the path. */
export const FileOutside: Story = { args: { decision: OUTSIDE } }

export const FileOutsideOpen: Story = {
  args: { decision: OUTSIDE },
  play: ({ canvasElement }) => canvasElement.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click(),
}

/** Its device cannot be reached: readable, with nothing to press. */
export const NotAnswerable: Story = { args: { answerable: false } }
