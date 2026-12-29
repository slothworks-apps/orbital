import type { ProviderEffort } from '@orbital/shared/providers'
import { Segmented } from './Segmented'

/** How hard a model is to think (canvas 84c EFFORT): its own levels, in its order and its words. */
export function EffortLevels({
  efforts,
  value,
  onChange,
  touch = false,
}: {
  efforts: readonly ProviderEffort[]
  value: string
  onChange: (id: string) => void
  /** The phone's height (canvas 84g). */
  touch?: boolean
}) {
  return (
    <Segmented
      label="Effort"
      size={touch ? 'levels-touch' : 'levels'}
      className="w-full"
      options={efforts.map((e) => ({ value: e.id, label: e.id, title: e.description || undefined }))}
      value={value}
      onChange={onChange}
    />
  )
}
