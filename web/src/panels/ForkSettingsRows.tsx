import { useEffect, useState } from 'react'
import { FORK_ENABLED_KEY, FORK_INSTRUCTIONS_KEY, HANDOFF_INSTRUCTIONS_KEY, forkEnabled } from '../lib/experimental'
import { Toggle } from '../ui/Checkbox'
import { TextArea } from '../ui/Input'
import { Row, ScopeSection, SectionLabel, SettingsInLink } from './settingsRows'

/**
 * Fork and handoff in Settings (spec 2026-11-29-fork-and-handoff-design
 * § Scope): its switch in Labs, and while it is on the two instruction texts
 * in Sessions, each empty for the built-in one. A text is saved when its
 * field loses focus.
 */

type Settings = Record<string, string | undefined>
type PatchAndSet = (patch: Record<string, string>) => Promise<boolean>

export function ForkLabsRow({
  settings,
  patchAndSet,
  onOpenSettings,
}: {
  settings: Settings
  patchAndSet: PatchAndSet
  onOpenSettings: () => void
}) {
  const on = forkEnabled(settings)
  return (
    <Row
      labs
      title="Fork and handoff"
      setting={FORK_ENABLED_KEY}
      desc="A session's menu offers Fork — a new session with a copy of the conversation, the original keeps running — and Hand off — a new session from a written handoff, with a clean context, and the original ends. Either can start on another device of the group."
    >
      <Toggle
        aria-label="Fork and handoff"
        checked={on}
        onChange={(checked) => void patchAndSet({ [FORK_ENABLED_KEY]: checked ? 'true' : 'false' })}
      />
      {on && <SettingsInLink section="Sessions" onOpen={onOpenSettings} />}
    </Row>
  )
}

/** Sessions → FORK & HANDOFF. */
export function ForkInstructionsGroup({ settings, patchAndSet }: { settings: Settings; patchAndSet: PatchAndSet }) {
  if (!forkEnabled(settings)) return null
  return (
    <ScopeSection keys={[FORK_INSTRUCTIONS_KEY, HANDOFF_INSTRUCTIONS_KEY]}>
      <SectionLabel>FORK &amp; HANDOFF</SectionLabel>
      <InstructionsField
        label="Fork instructions"
        hint="The first message of a fork, before your note. Empty: tells it that it is a fork and the original still runs."
        stored={settings[FORK_INSTRUCTIONS_KEY] ?? ''}
        onSave={(text) => void patchAndSet({ [FORK_INSTRUCTIONS_KEY]: text })}
      />
      <InstructionsField
        label="Handoff instructions"
        hint="What the session is asked to write for its successor. Empty: goal, state, what is done and left, decisions, key files."
        stored={settings[HANDOFF_INSTRUCTIONS_KEY] ?? ''}
        onSave={(text) => void patchAndSet({ [HANDOFF_INSTRUCTIONS_KEY]: text })}
      />
    </ScopeSection>
  )
}

function InstructionsField({
  label,
  hint,
  stored,
  onSave,
}: {
  label: string
  hint: string
  stored: string
  onSave: (text: string) => void
}) {
  const [draft, setDraft] = useState(stored)
  // A value another member set reaches the field while it holds no edit of its own.
  useEffect(() => setDraft(stored), [stored])
  return (
    <Row title={label} desc={hint}>
      <TextArea
        aria-label={label}
        size="sm"
        rows={4}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== stored) onSave(draft)
        }}
        className="w-full resize-y"
      />
    </Row>
  )
}
