import type { Meta, StoryObj } from '@storybook/react-vite'
import { AUTO_COMPACT_NOTICE_KEY, AUTO_COMPACT_NOTICE_PENDING } from '@orbital/shared/autoCompact'
import { SETTINGS } from '../../../site/demo/fake/fixtures'
import { useMapNotices } from '../store/mapNotices'
import { useOrbital } from '../store/store'
import { MapNoticeHost } from '../ui/MapNoticeHost'
import { useAutoCompactNotice } from './AutoCompactNotice'

function pending(): () => void {
  const before = useOrbital.getState()
  useOrbital.setState({
    settings: { ...SETTINGS, [AUTO_COMPACT_NOTICE_KEY]: AUTO_COMPACT_NOTICE_PENDING },
    settingsLoaded: true,
  })
  return () => {
    useOrbital.setState(before, true)
    useMapNotices.setState({ queue: [] })
  }
}

/** The message in the map's notice slot, queued by the hook `App` mounts. */
function AutoCompactNoticeDemo() {
  useAutoCompactNotice()
  return (
    <div className="relative h-[320px] w-full">
      <MapNoticeHost inWindow />
    </div>
  )
}

const meta = {
  title: 'Panels/AutoCompactNotice',
  component: AutoCompactNoticeDemo,
  parameters: { layout: 'fullscreen' },
  beforeEach: pending,
} satisfies Meta<typeof AutoCompactNoticeDemo>
export default meta

type Story = StoryObj<typeof meta>

/** Claude Code compacts sooner; Orbital keeps the full window. */
export const Offer: Story = {}
