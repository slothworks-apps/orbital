import { AUTO_COMPACT_FULL, MEMBER_WINDOW_DEFAULT } from '@orbital/shared/autoCompact'
import { formatContextWindow } from '../../lib/format'
import { Select } from '../../ui/Select'
import { Field } from './RoleForm'

const WINDOWS = [MEMBER_WINDOW_DEFAULT, '400000', AUTO_COMPACT_FULL]
const labelOf = (value: string): string => (value === AUTO_COMPACT_FULL ? 'Full window' : `${formatContextWindow(Number(value))} tokens`)

/** When the members of a crew sum up their conversations. Absent from a device older than it: nothing is drawn. */
export function MemberWindow({ value, onChange }: { value: string | undefined; onChange: (value: string) => void }) {
  if (value === undefined) return null
  const values = WINDOWS.includes(value) ? WINDOWS : [...WINDOWS, value]
  return (
    <Field label="MEMBERS SUM UP AT" note="sooner costs less">
      <Select aria-label="When members sum up their conversations" value={value} options={values.map((v) => ({ value: v, label: labelOf(v) }))} onChange={onChange} />
      <p className="fs-11.5 leading-[1.5] text-ink-900/60">For members on Claude. Your own setting holds where it is sooner.</p>
    </Field>
  )
}
