import type { Meta, StoryObj } from '@storybook/react-vite'
import { BILLING, DOCS, TAGS } from '../../../site/demo/fake/fixtures'
import type { ChatMessage } from '../lib/types'
import { useOrbital } from '../store/store'
import { DeniedRow } from './DeniedRow'
import { QuietRow } from './QuietRow'
import { SentMessageRow, type SessionMessageAction } from './SentMessageRow'

const COMMAND: ChatMessage = {
  id: 'denied', role: 'tool_use', toolName: 'exec_command', action: { kind: 'shell' },
  toolInput: { command: 'curl -s status.acme.com/api' },
}

const SEND: SessionMessageAction = { kind: 'sessionMessage', does: 'send', target: DOCS.id }
const SENT: ChatMessage = {
  id: 'sent', role: 'tool_use', toolName: 'mcp__orbital__orbital_act', action: SEND,
  toolInput: { operation: 'send_message', params: { id: DOCS.id, text: 'The API changed. Regenerate the client and tell me what broke.' } },
}
const DONE: ChatMessage = { id: 'sent-result', role: 'tool_result', text: '{"ok":true}' }

const meta = {
  title: 'Panels/QuietRow',
  component: QuietRow,
  args: { glyph: '✕', title: 'Denied', label: 'Denied', children: 'curl -s status.acme.com/api' },
  beforeEach: () => {
    const before = useOrbital.getState()
    useOrbital.setState({ sessions: { [BILLING.id]: BILLING, [DOCS.id]: DOCS }, tags: TAGS })
    return () => useOrbital.setState(before, true)
  },
  decorators: [
    (Story) => (
      <div className="w-[406px]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof QuietRow>
export default meta

type Story = StoryObj<typeof meta>

export const Playground: Story = {}

/** A request the user said no to, from an agent that takes no reason with it. */
export const Denied: Story = { render: () => <DeniedRow toolUse={COMMAND} /> }

/** A message to another session: its tag's dot, its name and a way there. */
export const MessageSent: Story = { render: () => <SentMessageRow action={SEND} toolUse={SENT} toolResult={DONE} /> }

/** Unfolded to the message. */
export const MessageSentOpen: Story = {
  ...MessageSent,
  play: ({ canvasElement }) => canvasElement.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click(),
}
