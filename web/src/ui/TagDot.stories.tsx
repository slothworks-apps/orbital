import type { Meta, StoryObj } from '@storybook/react-vite'
import { TagDot } from './TagDot'

const meta = {
  title: 'UI/TagDot',
  component: TagDot,
  args: { hue: 205 },
  render: () => (
    <div className="flex flex-col gap-2.5 fs-12 text-ink-300">
      {[
        { name: 'a tag', hue: 205 },
        { name: 'another tag', hue: 330 },
        { name: 'no tag', hue: null },
        { name: 'dim, in the ended list', hue: 205, dim: true },
      ].map(({ name, ...dot }) => (
        <span key={name} className="flex items-center gap-2">
          <TagDot {...dot} />
          {name}
        </span>
      ))}
    </div>
  ),
} satisfies Meta<typeof TagDot>
export default meta

export const All: StoryObj<typeof meta> = {}
