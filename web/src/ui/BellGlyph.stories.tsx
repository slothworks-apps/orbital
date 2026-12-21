import type { Meta, StoryObj } from '@storybook/react-vite'
import { Fragment } from 'react'
import { BellGlyph } from './BellGlyph'

const meta = {
  title: 'UI/BellGlyph',
  component: BellGlyph,
  args: { armed: false, size: 12 },
  argTypes: { size: { control: 'inline-radio', options: [12, 11, 10, 9] } },
  render: (args) => (
    <span className="inline-flex text-ink-100">
      <BellGlyph {...args} />
    </span>
  ),
} satisfies Meta<typeof BellGlyph>
export default meta

type Story = StoryObj<typeof meta>

export const Playground: Story = {}

/** Every size the canvas draws (81b–81e), at rest and armed, in the ink it sits in. */
export const Sizes: Story = {
  render: () => (
    <div className="grid grid-cols-[auto_repeat(4,40px)] items-center gap-3 font-mono fs-10.5 text-ink-900/60">
      <span />
      {[12, 11, 10, 9].map((size) => (
        <span key={size}>{size}</span>
      ))}
      {[false, true].map((armed) => (
        <Fragment key={String(armed)}>
          <span>{armed ? 'armed' : 'rest'}</span>
          {[12, 11, 10, 9].map((size) => (
            <span key={size} className={armed ? 'text-ink-100' : 'text-ink-500/82'}>
              <BellGlyph armed={armed} size={size} />
            </span>
          ))}
        </Fragment>
      ))}
    </div>
  ),
}
