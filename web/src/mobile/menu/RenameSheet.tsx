import { useEffect, useRef, useState } from 'react'
import { PrimaryButton, SecondaryButton } from '../ui'
import { canSaveTitle } from './sessionMenu'

/**
 * Rename, swapped into Session details (canvas 10j Rename; 10i shows it in
 * place): one field, prefilled and selected so typing replaces it, the hint
 * that only Orbital's label changes, Cancel and Save. Save is off for an
 * empty or unchanged title.
 */
export function RenameSheet({
  title,
  onSave,
  onCancel,
}: {
  title: string
  onSave: (next: string) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(title)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  const saveable = canSaveTitle(draft, title)

  // canvas 10j Rename: the panel's text sits 18 px in, the shell's 10 plus
  // this block's 8; 14 under the buttons before the keyboard.
  return (
    <form
      className="px-2 pb-3.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (saveable) onSave(draft.trim())
      }}
    >
      <div className="font-mono fs-10 tracking-[0.2em] text-ink-900/60">RENAME</div>
      <input
        ref={field}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        aria-label="Session title"
        enterKeyHint="done"
        className="mt-2.5 box-border h-13 w-full rounded-[14px] border border-accent/50 bg-space/60 px-3.5 fs-15 text-ink-100 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_10%,transparent)] outline-none"
      />
      <div className="mt-2 font-mono fs-10 text-ink-900/55">
        only Orbital&apos;s label · the folder and branch don&apos;t change
      </div>
      <div className="mt-3.5 flex gap-2">
        <div className="flex-1">
          <SecondaryButton variant="sheet" onClick={onCancel}>Cancel</SecondaryButton>
        </div>
        <div className="flex-1">
          <PrimaryButton variant="sheet" type="submit" disabled={!saveable}>Save</PrimaryButton>
        </div>
      </div>
    </form>
  )
}
