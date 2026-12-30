import type { Meta, StoryObj } from '@storybook/react-vite'
import mapShot from '../../../site/public/demo-images/map.webp'
import { apiFileImagePath, apiImagePath, configureImages } from '../lib/images'
import type { PictureCall } from '../lib/pictures'
import { PictureBlock } from './PictureBlock'

const PROMPT = 'Rolling hills at dusk, low sun, room for a headline on the left'
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()

function call(key: string, state: 'making' | 'done' | 'failed', startedAgo = 72): PictureCall {
  return {
    key,
    toolUse: {
      id: key, role: 'tool_use', toolName: 'image_generation', toolUseId: key, timestamp: ago(startedAgo),
      action: { kind: 'image', path: `/Users/demo/web/public/${key}.png` }, toolInput: { prompt: PROMPT },
    },
    ...(state === 'making' ? {} : {
      toolResult: {
        id: `${key}:result`, role: 'tool_result', toolUseId: key, timestamp: ago(startedAgo - 48),
        ...(state === 'done'
          ? { images: [{ ref: key, w: 1440, h: 900, bytes: 26_166 }] }
          : { isError: true, text: 'The request was rejected by the safety system.' }),
      },
    }),
  }
}

const meta = {
  title: 'Panels/PictureBlock',
  component: PictureBlock,
  beforeEach: () => {
    configureImages({ resolve: () => mapShot })
    return () => configureImages({ resolve: apiImagePath, resolvePath: apiFileImagePath })
  },
  args: { calls: [call('hero-desktop', 'done')], live: true, providerName: 'Codex' },
  render: (args) => (
    <div className="w-[406px]">
      <PictureBlock {...args} />
    </div>
  ),
} satisfies Meta<typeof PictureBlock>
export default meta

type Story = StoryObj<typeof meta>

export const Done: Story = {}

/** The frame is the picture's place already: words and time, no progress. */
export const Generating: Story = { args: { calls: [call('hero-desktop', 'making', 24)] } }

/** Made at the same time: tiles fill in the order the pictures arrive. */
export const Several: Story = {
  args: { calls: [call('hero-desktop', 'done'), call('hero-tablet', 'making'), call('hero-phone', 'done', 80)] },
}

/** One of several that failed says why under the others. */
export const SeveralWithAFailure: Story = {
  args: { calls: [call('hero-desktop', 'done'), call('hero-tablet', 'failed'), call('hero-phone', 'making')] },
}

/** One line with the provider's own reason, in no alarm colour. */
export const Failed: Story = { args: { calls: [call('hero-desktop', 'failed')] } }

/** The account's limit is reached: when it resets, and the way to the limits. */
export const OutOfLimit: Story = {
  args: {
    calls: [{
      key: 'hero',
      toolUse: { id: 'hero', role: 'tool_use', toolName: 'image_generation', toolUseId: 'hero', action: { kind: 'image' }, timestamp: ago(9) },
      toolResult: {
        id: 'hero:result', role: 'tool_result', toolUseId: 'hero', timestamp: ago(8), isError: true, saidBy: 'orbital',
        text: 'The image was not made: the usage limit is reached.', picture: { limit: { resetsAt: ago(-3600) } },
      },
    }],
  },
}
