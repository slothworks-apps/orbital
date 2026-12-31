import { createContext, useContext, type ReactNode } from 'react'
import { Button, type ButtonProps } from '../ui/Button'
import type { Piece } from './words'

/** The phone's sizes (`Feature - Houston` 88g) in place of the desktop's (88d–88f). */
export const TouchContext = createContext(false)
export const useTouch = () => useContext(TouchContext)

export function Line({ pieces }: { pieces: readonly Piece[] }) {
  return pieces.map((piece, i) =>
    typeof piece === 'string' ? piece : <b key={i} className="font-semibold text-ink-100">{piece.strong}</b>,
  )
}

export function Title({ children, quiet = false }: { children: ReactNode; quiet?: boolean }) {
  const touch = useTouch()
  return (
    <h2 className={`m-0 min-w-0 leading-[1.4] tracking-[-0.005em] text-ink-100 ${quiet ? 'font-semibold' : 'font-bold'} ${touch ? 'fs-17' : 'fs-15'}`}>
      {children}
    </h2>
  )
}

/** `selectable`: words worth copying, a reason a step failed. */
export function Text({ children, selectable = false }: { children: ReactNode; selectable?: boolean }) {
  const touch = useTouch()
  return <p data-selectable={selectable || undefined} className={`m-0 max-w-[520px] leading-[1.55] text-ink-600/88 ${touch ? 'fs-14' : 'fs-13'}`}>{children}</p>
}

/** The quiet word on what nothing can take back; it sits on the step itself (88e). */
export function CannotBeUndone() {
  return (
    <span className="inline-block flex-none whitespace-nowrap rounded-[5px] border border-ink-500/50 px-[7px] py-0.5 font-mono fs-9.5 text-ink-100">
      can’t be undone
    </span>
  )
}

/**
 * The buttons under an answer: a note, what steps back, what goes on. On the
 * phone the note stands above and the buttons share the width, the one that
 * goes on wider (88g).
 */
export function Actions({ note, children }: { note?: ReactNode; children?: ReactNode }) {
  const touch = useTouch()
  if (touch) {
    return (
      <div className="flex flex-col gap-2.5">
        {note && <div className="fs-12.5 leading-[1.45] text-ink-900/85">{note}</div>}
        {children && <div className="flex gap-2.5">{children}</div>}
      </div>
    )
  }
  return (
    <div className="flex items-center gap-2 pt-0.5">
      <span className="min-w-0 flex-1 fs-12 leading-[1.45] text-ink-900/85">{note}</span>
      {children}
    </div>
  )
}

export function Act({ main = false, ...rest }: Omit<ButtonProps, 'variant' | 'size' | 'className'> & { main?: boolean }) {
  const touch = useTouch()
  return (
    <Button
      variant={main ? 'primary-plain' : 'outline-clear'}
      size={touch ? 'command-answer-touch' : 'command-answer'}
      className={touch ? (main ? 'min-w-0 flex-[1.6]' : 'min-w-0 flex-1') : 'flex-none'}
      {...rest}
    />
  )
}

export function TextLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  const touch = useTouch()
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-none cursor-pointer whitespace-nowrap border-0 bg-transparent p-0 font-semibold text-sky ${touch ? '-my-3 py-3 fs-14' : 'fs-12.5'}`}
    >
      {children}
    </button>
  )
}

/** One of the ways on (88f): the whole row is the button. */
export function OptionRow({ label, sub, onPick }: { label: string; sub?: string; onPick: () => void }) {
  const touch = useTouch()
  return (
    <button
      type="button"
      onClick={onPick}
      className={[
        'flex w-full cursor-pointer flex-col justify-center border border-line/18 bg-space/35 text-left transition-colors hover:border-line/34 hover:bg-line/9 active:bg-line/9',
        touch ? 'min-h-14 rounded-[14px] px-3.5 py-2' : 'min-h-10 rounded-[9px] px-3 py-[7px]',
      ].join(' ')}
    >
      <span className={`font-semibold text-ink-100 ${touch ? 'fs-14.5' : 'fs-13.5'}`}>{label}</span>
      {sub && <span className="fs-12.5 leading-[1.45] text-ink-900/85">{sub}</span>}
    </button>
  )
}

export function Options({ children }: { children: ReactNode }) {
  return <div className={`flex flex-col ${useTouch() ? 'gap-2' : 'gap-1.5'}`}>{children}</div>
}

/** A value with its name: beside it on the desktop (88e), above it on the phone (88g). */
export function Field({ label, children, name }: { label: string; children: ReactNode; name?: string }) {
  const touch = useTouch()
  const caption = <span className={`font-mono fs-10 uppercase tracking-[0.14em] text-ink-900/85 ${touch ? '' : 'pt-2.5'}`}>{label}</span>
  return touch ? (
    <div role="group" aria-label={name ?? label} className="flex min-w-0 flex-col gap-1.5">
      {caption}
      {children}
    </div>
  ) : (
    <div role="group" aria-label={name ?? label} className="grid grid-cols-[64px_minmax(0,1fr)] items-start gap-3">
      {caption}
      {children}
    </div>
  )
}
