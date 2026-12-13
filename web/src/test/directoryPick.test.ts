import { afterEach, describe, expect, it } from 'vitest'
import { canChooseDirectory, parseDirectoryPick, pickDirectory } from '../lib/desktop'

type Bridge = Record<string, unknown>

function withBridge(bridge: Bridge | undefined): void {
  ;(window as unknown as { orbitalDesktop?: Bridge }).orbitalDesktop = bridge
}

afterEach(() => withBridge(undefined))

describe('parseDirectoryPick', () => {
  it('reads the three answers, anything else as a cancel', () => {
    expect(parseDirectoryPick({ kind: 'chosen', path: '/home/jan/repo' })).toEqual({ kind: 'chosen', path: '/home/jan/repo' })
    expect(parseDirectoryPick({ kind: 'unreachable' })).toEqual({ kind: 'unreachable' })
    expect(parseDirectoryPick({ kind: 'cancelled' })).toEqual({ kind: 'cancelled' })
    for (const raw of [null, 'path', { kind: 'chosen' }, { kind: 'chosen', path: '' }, { kind: 'other' }]) {
      expect(parseDirectoryPick(raw)).toEqual({ kind: 'cancelled' })
    }
  })
})

describe('pickDirectory', () => {
  it('asks a shell that can say why for the whole answer', async () => {
    withBridge({ serverHost: 'wsl', chooseDirectory: async () => null, chooseDirectoryResult: async () => ({ kind: 'unreachable' }) })
    expect(await pickDirectory('')).toEqual({ kind: 'unreachable' })
  })

  it('reads an older shell’s path or null as chosen or cancelled', async () => {
    withBridge({ chooseDirectory: async () => '/Users/me/repo' })
    expect(await pickDirectory('')).toEqual({ kind: 'chosen', path: '/Users/me/repo' })
    withBridge({ chooseDirectory: async () => null })
    expect(await pickDirectory('')).toEqual({ kind: 'cancelled' })
  })
})

describe('canChooseDirectory', () => {
  it('offers the system dialog wherever the shell has one, WSL included', () => {
    withBridge({ serverHost: 'wsl', chooseDirectory: async () => null })
    expect(canChooseDirectory()).toBe(true)
    withBridge(undefined)
    expect(canChooseDirectory()).toBe(false)
  })
})
