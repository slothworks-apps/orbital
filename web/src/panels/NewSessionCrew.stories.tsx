import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import type { CrewRole, CrewTemplate } from '@orbital/shared/crew'
import { CREW_STEP_GRID, CrewStep, standingPick, type CrewPick } from './NewSessionCrew'

const role = (id: string, over: Partial<CrewRole> = {}): CrewRole => ({
  id, name: id, instructions: '', model: null, access: 'write', mode: 'acceptEdits', place: 'shared', territory: [], startsMembers: false, ...over,
})

const TEMPLATES: CrewTemplate[] = [
  {
    id: 1, name: 'Release train', description: 'Release engineer, docs writer, smoke tests.', leadInstructions: '', limit: 6, updatedAt: 0,
    scope: { kind: 'project', root: '/w/web', name: 'web' },
    roles: [role('Release engineer', { territory: ['.github/**', 'version'] }), role('Docs writer', { territory: ['docs/**'] }), role('Smoke tester', { access: 'read', mode: null, place: 'own' })],
  },
  {
    id: 2, name: 'Large feature', description: 'A developer or two, a designer and a reviewer.', leadInstructions: '', limit: 10, updatedAt: 0,
    scope: { kind: 'global' },
    roles: [role('Developer', { place: 'own', startsMembers: true }), role('Designer'), role('Reviewer', { access: 'read', mode: null })],
  },
]

function Step({ templates, running }: { templates: CrewTemplate[]; running: boolean }) {
  const [pick, setPick] = useState<CrewPick | null>(null)
  const standing = standingPick(templates, pick)
  return (
    <div className="h-[600px] w-[1060px]">
      <div className={CREW_STEP_GRID}>
        <CrewStep
          running={running}
          leadMode="acceptEdits"
          view={{ templates, picked: templates.find((t) => t.id === standing), proposes: standing === 'propose', pick: setPick }}
        />
      </div>
    </div>
  )
}

const meta = {
  title: 'Panels/NewSessionCrew',
  component: Step,
  args: { templates: TEMPLATES, running: false },
} satisfies Meta<typeof Step>
export default meta

type Story = StoryObj<typeof meta>

/** `Feature - Crew` 86e: the project's templates before the global ones. */
export const Templates: Story = {}

/** No template yet: the lead proposes. */
export const NoTemplates: Story = { args: { templates: [] } }

/** *Make it a crew…*: the session is there already. */
export const Running: Story = { args: { templates: [], running: true } }
