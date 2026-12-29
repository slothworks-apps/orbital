import type { Meta, StoryObj } from '@storybook/react-vite'
import { CODEX_PROVIDER } from '../../../site/demo/fake/fixtures'
import { BUILT_IN_MODES } from '../lib/providers'
import { ModeMark } from './ModeMark'

const modes = CODEX_PROVIDER.modes.list

/** Canvas 84c "Two families of modes": dots where each action is asked about, squares where a sandbox decides. */
const meta = {
  title: 'UI/ModeMark',
  component: ModeMark,
  args: { mode: modes[0], modes, size: 'header' },
  render: ({ size }) => (
    <div className="flex flex-col gap-5">
      {[BUILT_IN_MODES.list, modes].map((list) => (
        <div key={list[0].id} className="flex gap-6">
          {list.map((mode) => (
            <div key={mode.id} className="flex items-center gap-2">
              <ModeMark mode={mode} modes={list} size={size} />
              <span className="fs-12 text-ink-500/85">{mode.name}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  ),
} satisfies Meta<typeof ModeMark>
export default meta
type Story = StoryObj<typeof meta>

export const Header: Story = {}
export const Card: Story = { args: { size: 'card' } }
export const Touch: Story = { args: { size: 'touch' } }
