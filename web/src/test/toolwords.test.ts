import { describe, expect, it } from 'vitest'
import { toolWord } from '../lib/toolWords'

describe('toolWord', () => {
  it('keeps the names Claude Code gives its tools', () => {
    expect(toolWord('Bash', { kind: 'shell' })).toBe('Bash')
    expect(toolWord('WebSearch', { kind: 'web', does: 'search' })).toBe('WebSearch')
  })

  it('says what another agent\'s call does instead of its wire name', () => {
    expect(toolWord('exec_command', { kind: 'shell' })).toBe('Shell')
    expect(toolWord('apply_patch', { kind: 'edit', change: 'delete', path: '/a' })).toBe('Delete')
    expect(toolWord('apply_patch', { kind: 'edit' })).toBe('Edit')
    expect(toolWord('mcp__orbital__orbital_act', { kind: 'sessionMessage', does: 'send' })).toBe('Message')
    expect(toolWord('wait_agent', { kind: 'other' })).toBe('Wait agent')
  })

  it('leaves a name it cannot read as it came', () => {
    expect(toolWord('SomethingNew', { kind: 'other' })).toBe('SomethingNew')
    expect(toolWord('exec_command')).toBe('exec_command')
    expect(toolWord(undefined)).toBe('Tool')
  })
})
