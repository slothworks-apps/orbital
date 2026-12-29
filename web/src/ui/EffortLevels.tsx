import type { ProviderEffort } from '@orbital/shared/providers'
import { Segmented } from './Segmented'

/** How hard a model is to think (canvas 84c EFFORT): its own levels, in its order and its words. */
export function EffortLevels({
  efforts,
  value,
  onChange,
}: {
  efforts: readonly ProviderEffort[]
  value: string
  onChange: (id: string) => void
}) {
  return (
    <Segmented
      label="Effort"
      size="levels"
      className="w-full"
      options={efforts.map((e) => ({ value: e.id, label: e.id, title: e.description || undefined }))}
      value={value}
      onChange={onChange}
    />
  )
}
