import { useEffect, useState } from 'react'
import { FORK_ENABLED_KEY, FORK_INSTRUCTIONS_KEY, HANDOFF_INSTRUCTIONS_KEY, forkEnabled } from '../lib/experimental'
import { Toggle } from '../ui/Checkbox'
import { TextArea } from '../ui/Input'

/**
 * Settings → Labs → Fork and handoff (spec 2026-11-29-fork-and-handoff-design
 * § Scope): the switch, and while it is on the two instruction texts, each
 * empty for the built-in one. A text is saved when its field loses focus.
 */
export function ForkSettingsRows({
  settings,
  patchAndSet,
}: {
  settings: Record<string, string | undefined>
  patchAndSet: (patch: Record<string, string>) => Promise<boolean>
}) {
  const on = forkEnabled(settings)
  return (
    <>
      {/* The Labs entry's grid, as Views' (64f). */}
      <div className="grid grid-cols-[minmax(0,1fr)_280px] items-start gap-6 border-t border-line/8 py-[13px]">
        <div>
          <div className="fs-13.5 font-semibold text-ink-100">Fork and handoff</div>
          <div className="mt-1 fs-12 leading-[1.5] text-ink-900/70 [text-wrap:pretty]">
            A session's menu offers Fork — a new session with a copy of the conversation, the original keeps running — and
            Hand off — a new session from a written handoff, with a clean context, and the original ends. Either can start
            on another device of the group.
          </div>
        </div>
        <div className="flex min-w-0 flex-col items-start gap-2">
          <Toggle
            aria-label="Fork and handoff"
            checked={on}
            onChange={(checked) => void patchAndSet({ [FORK_ENABLED_KEY]: checked ? 'true' : 'false' })}
          />
        </div>
      </div>
      {on && (
        <>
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
        </>
      )}
    </>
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
    <div className="flex flex-col gap-1.5 pb-[13px]">
      <div className="fs-12.5 font-semibold text-ink-200">{label}</div>
      <div className="fs-12 leading-[1.5] text-ink-900/70 [text-wrap:pretty]">{hint}</div>
      <TextArea
        aria-label={label}
        size="sm"
        rows={4}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== stored) onSave(draft)
        }}
        className="resize-y"
      />
    </div>
  )
}
