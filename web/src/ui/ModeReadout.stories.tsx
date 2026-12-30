import type { Meta, StoryObj } from '@storybook/react-vite'
import { CODEX_PROVIDER } from '../../../site/demo/fake/fixtures'
import { BUILT_IN_MODES } from '../lib/providers'
import { ModeReadout, UnlistedMode } from './ModeReadout'

/** The detail header's mode that cannot be picked: a terminal's session, a device out of reach. */
const meta = {
  title: 'UI/ModeReadout',
  component: ModeReadout,
  args: { mode: BUILT_IN_MODES.default },
  render: ({ modes = BUILT_IN_MODES.list }) => (
    <div className="flex gap-2">
      {modes.map((mode) => (
        <ModeReadout key={mode.id} mode={mode.id} modes={modes} />
      ))}
    </div>
  ),
} satisfies Meta<typeof ModeReadout>
export default meta

type Story = StoryObj<typeof meta>

export const Dots: Story = {}
export const Squares: Story = { args: { modes: CODEX_PROVIDER.modes.list } }
/** The list was not given to this device: the desktop's and the phone's. */
export const Unlisted: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <UnlistedMode mode=":workspace" />
      <UnlistedMode mode=":workspace" touch />
    </div>
  ),
}
