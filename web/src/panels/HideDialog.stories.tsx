import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { BILLING } from '../../../site/demo/fake/fixtures'
import type { ApiSession } from '../lib/types'
import { useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import { HideDialog } from './HideDialog'

const AWAY = { id: 'air', name: 'MacBook Air', kind: 'desktop', os: 'macOS', online: false, asOf: 1 }
const LONG = { ...AWAY, id: 'studio', name: 'Design studio MacBook Pro 16-inch, second floor' }
const at = (id: string, title: string, machine = AWAY): ApiSession => ({ ...BILLING, id, title, machine })

/** An offline device with three sessions, and the group that gives it its chip. */
function seed(): () => void {
  const before = useOrbital.getState()
  const members = [AWAY, LONG].map(({ id, name, kind, os }) => ({ id, name, kind, os, self: false, state: 'offline', tooOld: false }))
  useOrbital.setState({
    sessions: {
      a: at('a', BILLING.title), b: at('b', 'Relay reconnect'), c: at('c', 'Release notes'),
      long: at('long', 'Relay reconnect: keep the socket alive through sleep, a network change and a captive portal, without losing the queue', LONG),
      other: at('other', 'Push queue', LONG),
    },
    remote: { group: { members } } as unknown as ReturnType<typeof useOrbital.getState>['remote'],
  })
  return () => useOrbital.setState(before, true)
}

function HideDialogDemo({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(true)
  return (
    <div className="min-h-screen p-6">
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Hide…
      </Button>
      <HideDialog open={open} sessionId={sessionId} onClose={() => setOpen(false)} />
    </div>
  )
}

const meta = {
  title: 'Panels/HideDialog',
  component: HideDialogDemo,
  parameters: { layout: 'fullscreen' },
  beforeEach: seed,
} satisfies Meta<typeof HideDialogDemo>
export default meta

type Story = StoryObj<typeof meta>

/** A session of an offline device that has two more. */
export const Open: Story = { args: { sessionId: 'a' } }

/** A title over two lines and a device name past its line: both are cut, the count and the buttons stay. */
export const LongNames: Story = { args: { sessionId: 'long' } }
