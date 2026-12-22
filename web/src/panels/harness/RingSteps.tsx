import type { HarnessTemplate } from '../../lib/types'
import { ringStepsOf } from '../../lib/useSessionAlert'
import { BellGlyph } from '../../ui/BellGlyph'

/**
 * RINGS WHEN DONE (canvas `Feature - Armed alert` 81h): the steps the picked
 * template marks to ring, each with its bell. A tap keeps that step silent
 * for this run only — outline bell, muted title, "off this run" — and the
 * template keeps its marks. Rendered only when the template marks steps.
 *
 * `inline` is 30c's, inside the selected template's block under a hairline;
 * `card` is New session's (65), a block of its own between Feeling lucky and
 * STEPS. The rows are the same.
 */
export function RingSteps({
  template,
  off,
  onToggle,
  variant,
}: {
  template: Pick<HarnessTemplate, 'steps' | 'ringSteps'>
  off: ReadonlySet<string>
  onToggle: (stepId: string) => void
  variant: 'inline' | 'card'
}) {
  const marked = new Set(ringStepsOf(template))
  if (marked.size === 0) return null
  const card = variant === 'card'
  return (
    <div
      className={
        card
          ? 'flex flex-col gap-0.5 rounded-[9px] border border-line/12 bg-space/45 px-2.5 pb-2 pt-2.5'
          : 'flex flex-col gap-0.5 border-t border-line/8 pt-[9px]'
      }
    >
      <div
        className={[
          'flex items-center gap-2 px-1 pb-1 font-mono tracking-[0.16em] text-ink-900/60',
          card ? 'fs-10' : 'fs-9.5',
        ].join(' ')}
      >
        RINGS WHEN DONE
        <span aria-hidden className="flex-1" />
        <span className="tracking-[0.04em] text-ink-900/45">from the template</span>
      </div>
      {template.steps.map((step, i) => {
        if (!marked.has(step.id)) return null
        const on = !off.has(step.id)
        return (
          <button
            key={step.id}
            type="button"
            aria-pressed={on}
            title={on ? 'Turn off for this run' : 'Turn back on'}
            onClick={() => onToggle(step.id)}
            className="grid min-h-[30px] w-full grid-cols-[18px_20px_minmax(0,1fr)_auto] items-center gap-2 rounded-[6px] px-1 py-0.5 text-left hover:bg-ink-50/5"
          >
            <span className={on ? 'text-ink-100' : 'text-ink-900/60'}>
              <BellGlyph armed={on} size={11} />
            </span>
            <span className="font-mono fs-10 text-ink-900/60">{String(i + 1).padStart(2, '0')}</span>
            <span className={['truncate fs-12', on ? 'text-ink-100' : 'text-ink-900/60'].join(' ')}>{step.title}</span>
            <span className="font-mono fs-9.5 text-ink-900/45">{on ? 'rings' : 'off this run'}</span>
          </button>
        )
      })}
      <div className="px-1 pt-1 font-mono fs-9.5 text-ink-900/45">tap a bell to keep a step silent this run</div>
    </div>
  )
}
