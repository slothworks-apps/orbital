import { describe, expect, it } from 'vitest'
import { ApiError } from '../lib/api'
import { folderMissingOf, relocationRows } from '../lib/relocation'

describe('folderMissingOf', () => {
  it('reads the folder and the sentence off a 409 folder_missing', () => {
    const err = new ApiError('{"error":"folder_missing","message":"gone","path":"/w/x"}', 409)
    expect(folderMissingOf(err)).toEqual({ path: '/w/x', message: 'gone' })
  })

  it('is null for any other refusal, a body that is not JSON, and another status', () => {
    expect(folderMissingOf(new ApiError('{"error":"in_setup"}', 409))).toBeNull()
    expect(folderMissingOf(new ApiError('session is live in a terminal', 409))).toBeNull()
    expect(folderMissingOf(new ApiError('{"error":"folder_missing"}', 500))).toBeNull()
    expect(folderMissingOf(new Error('{"error":"folder_missing"}'))).toBeNull()
  })
})

describe('relocationRows', () => {
  it('offers the worktree back first, then the repository', () => {
    const rows = relocationRows({
      path: '/w/repo/.claude/worktrees/x', missing: true,
      restore: { path: '/w/repo/.claude/worktrees/x', repo: '/w/repo', branch: 'feat/x', fromOrigin: false },
      repo: { path: '/w/repo' },
    })
    expect(rows.map((r) => [r.choice, r.label, r.path])).toEqual([
      ['restore', 'Restore', '/w/repo/.claude/worktrees/x'],
      ['repo', 'Continue in repo', '/w/repo'],
    ])
    expect(rows.map((r) => r.tip)).toEqual([
      'Restore the worktree on feat/x at the same path',
      'Continue in the main checkout, /w/repo',
    ])
  })

  it('offers nothing for a folder that is there, or when nothing was found', () => {
    expect(relocationRows({ path: '/w', missing: false, restore: null, repo: null })).toEqual([])
    expect(relocationRows({ path: '/w', missing: true, restore: null, repo: null })).toEqual([])
    expect(relocationRows(null)).toEqual([])
  })
})
