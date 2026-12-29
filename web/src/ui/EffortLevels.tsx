import type { ProviderEffort } from '@orbital/shared/providers'
import { Segmented } from './Segmented'

/**
 * How hard a model is to think (canvas 84c EFFORT): its own levels, in its
 * order and its words, and what the chosen one means, where the model says so
 * (the line is not on the canvas).
 */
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
  const says = efforts.find((e) => e.id === value)?.description
  return (
    <div className="flex w-full flex-col gap-1.5">
      <Segmented
        label="Effort"
        size={touch ? 'levels-touch' : 'levels'}
        className="w-full"
        options={efforts.map((e) => ({ value: e.id, label: e.id, title: e.description || undefined }))}
        value={value}
        onChange={onChange}
      />
      {says && (
        <span className={`leading-[1.4] [text-wrap:pretty] ${touch ? 'fs-12 text-ink-900/85' : 'fs-11.5 text-ink-900/80'}`}>{says}</span>
      )}
    </div>
  )
}
