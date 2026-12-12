import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { browserExtensionDir } from '../src/lib/browserExtension'

describe('browserExtensionDir', () => {
  it('is the resources copy in the packaged app and the build output from the repository', () => {
    const where = {
      resourcesPath: '/Applications/Orbital.app/Contents/Resources',
      repoRoot: '/src/orbital',
    }
    expect(browserExtensionDir({ ...where, isPackaged: true })).toBe(
      join(where.resourcesPath, 'browser-extension'),
    )
    expect(browserExtensionDir({ ...where, isPackaged: false })).toBe(
      join(where.repoRoot, 'browser-extension', 'dist'),
    )
  })
})
