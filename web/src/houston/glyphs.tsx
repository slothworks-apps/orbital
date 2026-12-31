import type { ItemState } from './store'

/** Houston's mark: a headset microphone (`Feature - Houston` 88b). */
export function HoustonGlyph({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" className="block flex-none">
      <path d="M5.7 1.3H10.3L12.1 3.4V8.2L10.3 10.3H5.7L3.9 8.2V3.4Z" />
      <path d="M6.5 4.3H9.5M6.5 7.3H9.5" />
      <path d="M8 10.3V14.4M5.2 14.4H10.8" />
    </svg>
  )
}

/** What became of a step (88d–88f): marks that change, none that spin. */
export function StateMark({ state, size = 14 }: { state: ItemState; size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" className="block flex-none">
      {state === 'done' && <path d="M2.6 7.4 5.6 10.3 11.4 3.9" strokeWidth={1.6} />}
      {state === 'running' && (
        <>
          <circle cx={7} cy={7} r={4.8} strokeWidth={1.3} />
          <circle cx={7} cy={7} r={2} fill="currentColor" stroke="none" />
        </>
      )}
      {state === 'pending' && <circle cx={7} cy={7} r={4.6} strokeWidth={1.2} strokeDasharray="1.6 2" />}
      {state === 'failed' && (
        <>
          <circle cx={7} cy={7} r={5.6} strokeWidth={1.3} />
          <path d="M5 5 9 9M9 5 5 9" strokeWidth={1.3} />
        </>
      )}
      {state === 'skipped' && <path d="M3.4 7H10.6" strokeWidth={1.5} />}
    </svg>
  )
}
