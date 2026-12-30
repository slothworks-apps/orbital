import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { EffortLevels } from './EffortLevels'

const EFFORTS = [
  { id: 'low', description: 'Quick answers, little thinking.' },
  { id: 'medium', description: 'Balances speed and thinking for everyday work.' },
  { id: 'high', description: 'Thinks longer over hard problems.' },
  { id: 'xhigh', description: 'Thinks the longest, for the hardest work.' },
]

const meta = {
  title: 'UI/EffortLevels',
  component: EffortLevels,
  args: { efforts: EFFORTS, value: 'medium', onChange: () => {} },
  render: function Render(args) {
    const [value, setValue] = useState(args.value)
    return (
      <div className="w-[358px]">
        <EffortLevels {...args} value={value} onChange={setValue} />
      </div>
    )
  },
} satisfies Meta<typeof EffortLevels>
export default meta

type Story = StoryObj<typeof meta>

export const Levels: Story = {}
/** The phone's. */
export const Touch: Story = { args: { touch: true } }
/** A model that does not say what its levels mean. */
export const WithoutDescriptions: Story = { args: { efforts: EFFORTS.map(({ id }) => ({ id, description: '' })) } }
