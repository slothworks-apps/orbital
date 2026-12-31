import { describe, expect, it } from 'vitest'
import { changesFact, checkoutText, prText } from '../mobile/details/facts'
import type { BranchPr, GitLocation } from '../lib/types'

const none = { added: 0, removed: 0 }

describe('changesFact', () => {
  it('adds the committed and uncommitted work up, and says how much is not committed', () => {
    expect(changesFact({ parent: 'main', committed: { added: 300, removed: 40 }, uncommitted: { added: 12, removed: 8 } })).toEqual({
      total: { added: '+312', removed: '−48' }, sub: 'against main, +12 −8 not committed',
    })
  })

  it('does not repeat the count when all of it is uncommitted, nor name it when none is', () => {
    expect(changesFact({ parent: 'main', committed: none, uncommitted: { added: 12, removed: 8 } }).sub).toBe('against main, not committed')
    expect(changesFact({ parent: 'main', committed: { added: 3, removed: 0 }, uncommitted: none }).sub).toBe('against main')
  })

  it('without a parent counts only uncommitted work', () => {
    expect(changesFact({ parent: null, committed: none, uncommitted: { added: 2, removed: 1 } })).toEqual({
      total: { added: '+2', removed: '−1' }, sub: 'not committed',
    })
    expect(changesFact({ parent: null, committed: none, uncommitted: none }).total).toBeNull()
  })
})

describe('prText', () => {
  const pr: BranchPr = { number: 1, url: '', state: 'open', review: null, checks: null, base: 'main' }
  it('leaves out what the pull request does not have', () => {
    expect(prText(pr)).toBe('open')
    expect(prText({ ...pr, review: 'approved', checks: { passed: 8, failed: 0, pending: 3 } })).toBe('open, approved, checks 8 passed · 3 running')
  })
})

describe('checkoutText', () => {
  const git: GitLocation = { ref: 'x', detached: false, worktree: false, defaultBranch: false }
  it('names the checkout, a worktree by its folder', () => {
    expect(checkoutText(git, '/a/repo', null)).toBe('main checkout')
    expect(checkoutText({ ...git, worktree: true, detached: true }, '/a/.claude/worktrees/fix', null)).toBe('worktree fix, detached HEAD')
  })
})
