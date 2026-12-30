import type { Meta, StoryObj } from '@storybook/react-vite'
import { TAGS } from '../../../site/demo/fake/fixtures'
import { FromSessionBlock } from './FromSessionBlock'

const meta = {
  title: 'Panels/FromSessionBlock',
  component: FromSessionBlock,
  args: {
    sender: { id: 'hero-images', title: 'hero-images', provider: 'codex', providerName: 'Codex', tag: { name: 'web', hue: TAGS[0].hue } },
    children: <p className="fs-13.5">Both pictures are in web/public/hero.</p>,
  },
  render: (args) => (
    <div className="w-[406px]">
      <FromSessionBlock {...args} />
    </div>
  ),
} satisfies Meta<typeof FromSessionBlock>
export default meta

type Story = StoryObj<typeof meta>

export const Playground: Story = {}

/** The sender runs on another device of the group, and has no tag. */
export const FromAnotherDevice: Story = {
  args: {
    sender: { id: 'docs', title: 'docs', provider: 'claude', providerName: 'Claude', tag: null, machine: { id: 'server', name: 'build-server' } },
  },
}

/** Not delivered yet: a hook holds the session. */
export const Waiting: Story = { args: { waiting: true } }
