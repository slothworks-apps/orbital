import type { Meta, StoryObj } from '@storybook/react-vite'
import { ProviderLine } from './ProviderMark'

const meta = {
  title: 'UI/ProviderMark',
  component: ProviderLine,
  decorators: [
    (Story) => (
      <div className="w-56 font-mono fs-10.5 text-ink-900/65">
        <Story />
      </div>
    ),
  ],
  args: { name: 'Codex', children: '~/work/web' },
} satisfies Meta<typeof ProviderLine>

export default meta
type Story = StoryObj<typeof meta>

export const Path: Story = {}

/** The path gives way, the name does not. */
export const LongPath: Story = {
  args: { name: 'Antigravity', children: '~/work/platform/services/auth/session-store' },
}

/** While every session is Claude's. */
export const NoProvider: Story = { args: { name: null } }

/** The Desk card's. */
export const WithoutDot: Story = { args: { dot: false, children: 'GPT-6 Sol' } }
