import type { Meta, StoryObj } from '@storybook/react-vite'
import { UnknownProvider } from './UnknownProvider'

/** Canvas 84g "THE SAME ON AN OLDER MAC". */
const meta = {
  title: 'Panels/UnknownProvider',
  component: UnknownProvider,
  args: { session: { provider: 'grok-build', providerName: 'Grok Build', machine: undefined } },
  render: (args) => (
    <div style={{ width: 450, height: 360 }}>
      <UnknownProvider {...args} />
    </div>
  ),
} satisfies Meta<typeof UnknownProvider>
export default meta
type Story = StoryObj<typeof meta>

export const Here: Story = {}
