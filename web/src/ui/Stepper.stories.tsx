import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { Stepper } from './Stepper'

const meta = {
  title: 'UI/Stepper',
  component: Stepper,
  args: { value: 5, min: 1, max: 30, label: 'Members at most', unit: 'members', onChange: () => {} },
  render: function Live(args) {
    const [value, setValue] = useState(args.value)
    return <Stepper {...args} value={value} onChange={setValue} />
  },
} satisfies Meta<typeof Stepper>

export default meta
type Story = StoryObj<typeof meta>

export const Field: Story = {}
export const Inline: Story = { args: { size: 'inline', unit: '' } }
export const AtItsEnd: Story = { args: { value: 1 } }
