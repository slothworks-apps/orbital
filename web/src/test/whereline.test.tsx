import { describe, it, expect, vi } from 'vitest'
import { act, render, screen, fireEvent } from '@testing-library/react'
import { WhereLine } from '../panels/WhereLine'
import { WHERE_POPUP_DELAY_MS } from '../panels/WhereButton'

const LONG = 'feature/interactive-decisions-and-questions'

const MAIN = { ref: 'main', detached: false, worktree: false, defaultBranch: true }

function renderLine(git: typeof MAIN & { main?: string }, panelWidthPx = 360) {
  return render(
    <WhereLine
      path="~/…/slothworks/orbital"
      fullPath="/Users/tomin/Projects/slothworks/orbital"
      git={git}
      sessionId="s1"
      panelWidthPx={panelWidthPx}
    />,
  )
}

describe('WhereLine', () => {
  it('names the checkout in words and gives the whole branch and path in the popup', () => {
    vi.useFakeTimers()
    try {
      const { container } = renderLine({ ref: LONG, detached: false, worktree: true, defaultBranch: false, main: '/Users/tomin/Projects/slothworks/orbital' })
      expect(container.textContent ?? '').not.toContain(LONG)

      const button = screen.getByTestId('where-button')
      fireEvent.mouseEnter(button)
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
      act(() => {
        vi.advanceTimersByTime(WHERE_POPUP_DELAY_MS)
      })
      const tip = screen.getByRole('tooltip')
      expect(tip).toHaveTextContent('Worktree')
      expect(tip).toHaveTextContent(LONG)
      expect(tip).toHaveTextContent('/Users/tomin/Projects/slothworks/orbital')

      fireEvent.mouseLeave(button)
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('hangs the popup outside anything that clips overflow', () => {
    vi.useFakeTimers()
    try {
      const { container } = renderLine({ ...MAIN, ref: LONG, defaultBranch: false })
      fireEvent.mouseEnter(screen.getByTestId('where-button'))
      act(() => {
        vi.advanceTimersByTime(WHERE_POPUP_DELAY_MS)
      })
      const tip = screen.getByRole('tooltip')

      const clipping: string[] = []
      for (let el = tip.parentElement; el && el !== container; el = el.parentElement) {
        if (el.className.includes('overflow-hidden')) clipping.push(el.className)
      }
      expect(clipping).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the menu on a right-click, with the copies', () => {
    renderLine({ ...MAIN, ref: 'feat/tray', defaultBranch: false })
    fireEvent.contextMenu(screen.getByTestId('where-button'), { clientX: 40, clientY: 10 })
    expect(screen.getByRole('menuitem', { name: /Copy path/ })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /Copy branch name/ })).toBeInTheDocument()
  })

  it('offers no menu for a stand-in', () => {
    render(
      <WhereLine
        path="~/…/slothworks/orbital"
        fullPath="/Users/tomin/Projects/slothworks/orbital"
        git={{ ref: 'naming…', detached: false, worktree: true, defaultBranch: false }}
        standIn
        sessionId="s1"
        panelWidthPx={600}
      />,
    )
    fireEvent.contextMenu(screen.getByTestId('where-button'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('reads out the kind, the branch and the full path', () => {
    renderLine({ ref: 'tray-mode', detached: false, worktree: true, defaultBranch: false })
    expect(
      screen.getByLabelText('Worktree · branch tray-mode · /Users/tomin/Projects/slothworks/orbital'),
    ).toBeInTheDocument()
  })

  it('says a detached HEAD is detached', () => {
    renderLine({ ref: '7dd4938', detached: true, worktree: false, defaultBranch: false })
    expect(
      screen.getByLabelText('Main checkout · detached at 7dd4938 · /Users/tomin/Projects/slothworks/orbital'),
    ).toBeInTheDocument()
  })

  it('draws nothing but the path outside a repository', () => {
    render(
      <WhereLine
        path="~/…/notes/weekly"
        fullPath="/Users/tomin/Documents/notes/weekly"
        git={null}
        sessionId="s1"
        panelWidthPx={360}
      />,
    )
    expect(screen.queryByTestId('git-reading')).not.toBeInTheDocument()
    expect(screen.getByLabelText('/Users/tomin/Documents/notes/weekly')).toHaveTextContent(
      '~/…/notes/weekly',
    )
  })
})
