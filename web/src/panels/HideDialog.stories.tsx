import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { BILLING } from '../../../site/demo/fake/fixtures'
import type { ApiSession } from '../lib/types'
import { useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import { HideDialog } from './HideDialog'

const AWAY = { id: 'air', name: 'MacBook Air', kind: 'desktop', os: 'macOS', online: false, asOf: 1 }
const at = (id: string, title: string): ApiSession => ({ ...BILLING, id, title, machine: AWAY })

/** An offline device with three sessions, and the group that gives it its chip. */
function seed(): () => void {
  const before = useOrbital.getState()
  const member = {
    id: AWAY.id, name: AWAY.name, kind: AWAY.kind, os: AWAY.os, self: false, state: 'offline', tooOld: false,
  }
  useOrbital.setState({
    sessions: { a: at('a', BILLING.title), b: at('b', 'Relay reconnect'), c: at('c', 'Release notes') },
    remote: { group: { members: [member] } } as unknown as ReturnType<typeof useOrbital.getState>['remote'],
  })
  return () => useOrbital.setState(before, true)
}

function HideDialogDemo() {
  const [open, setOpen] = useState(true)
  return (
    <div className="min-h-screen p-6">
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Hide…
      </Button>
      <HideDialog open={open} sessionId="a" onClose={() => setOpen(false)} />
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
export const Open: Story = {}
