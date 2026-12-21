import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Input } from '../ui/Input'

describe('Input with highlight', () => {
  it('keeps the same field, and its focus, as colours come and go', () => {
    const tokens = [{ content: 'orbital', color: 'var(--color-accent)' }]
    const { container, rerender } = render(<Input highlight={null} value="orbital" onChange={() => {}} />)
    const field = container.querySelector('input')!
    field.focus()
    // The grammar arrives, then the pattern stops compiling mid-typing.
    rerender(<Input highlight={tokens} value="orbital" onChange={() => {}} />)
    rerender(<Input highlight={null} value="orbital(" onChange={() => {}} />)
    expect(container.querySelector('input')).toBe(field)
    expect(document.activeElement).toBe(field)
  })
})
