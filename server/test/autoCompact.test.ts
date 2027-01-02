import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FULL_WINDOW_TOKENS, parseAutoCompact } from '@orbital/shared/autoCompact';
import { autoCompactWindowFor, decidesOwnCompaction } from '../src/providers/claude/autoCompact.js';
import { measureContextUsed } from '../src/providers/claude/contextUsage.js';
import { queryOptions } from '../src/providers/claude/options.js';
import { everyTool } from './everyTool.js';
import { makeTmpDir } from './tmp.js';

function dirs() {
  const claudeDir = makeTmpDir('compact-claude');
  const cwd = makeTmpDir('compact-cwd');
  mkdirSync(join(cwd, '.claude'));
  return { claudeDir, cwd };
}

describe('the auto-compact window a session starts with', () => {
  it('reads anything it does not know as the default', () => {
    for (const raw of [undefined, null, '', 'full', 'nonsense', '-1', '5000', '1.5']) expect(parseAutoCompact(raw)).toBe('full');
    expect(parseAutoCompact('600000')).toBe(600_000);
    expect(parseAutoCompact('claude')).toBe('claude');
  });

  it('is the full one by default, a count when picked, and the CLI\'s own on request', () => {
    const { claudeDir, cwd } = dirs();
    expect(autoCompactWindowFor(undefined, claudeDir, cwd)).toBe(FULL_WINDOW_TOKENS);
    expect(autoCompactWindowFor('600000', claudeDir, cwd)).toBe(600_000);
    expect(autoCompactWindowFor('claude', claudeDir, cwd)).toBeNull();
  });

  it('is never more than a crew allows its member, and sooner where the user wants it sooner', () => {
    const { claudeDir, cwd } = dirs();
    for (const setting of ['full', 'claude', '600000']) expect(autoCompactWindowFor(setting, claudeDir, cwd, 200_000)).toBe(200_000);
    expect(autoCompactWindowFor('150000', claudeDir, cwd, 200_000)).toBe(150_000);
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ autoCompactWindow: 120_000 }));
    expect(autoCompactWindowFor('full', claudeDir, cwd, 200_000)).toBe(120_000);
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ autoCompactWindow: 700_000 }));
    expect(autoCompactWindowFor('full', claudeDir, cwd, 200_000)).toBe(200_000);
  });

  it.each([
    ['the user\'s settings', 'user', { autoCompactWindow: 300_000 }],
    ['one model\'s settings', 'user', { modelSettings: { 'claude-opus-5-6': { autoCompactWindow: 'auto' } } }],
    ['the project\'s settings', 'settings.json', { autoCompactWindow: 300_000 }],
    ['the project\'s local settings', 'settings.local.json', { autoCompactWindow: 300_000 }],
  ])('leaves a window set in %s alone, unless one was picked in Orbital', (_name, where, content) => {
    const { claudeDir, cwd } = dirs();
    const path = where === 'user' ? join(claudeDir, 'settings.json') : join(cwd, '.claude', where);
    writeFileSync(path, JSON.stringify(content));
    expect(autoCompactWindowFor('full', claudeDir, cwd)).toBeNull();
    expect(autoCompactWindowFor('600000', claudeDir, cwd)).toBe(600_000);
  });

  it('goes beside the servers kept out, not over them', () => {
    const { claudeDir, cwd } = dirs();
    writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'db' } } }));
    const options = queryOptions(
      { sessionId: 's1', cwd, permissionMode: 'plan', fork: false, appendix: null, tools: everyTool('s1') },
      { claudeDir, dirEnv: {}, canUseTool: (() => {}) as any, autoCompactSetting: () => 'full' },
    );
    expect(options.settings).toEqual({ disabledMcpjsonServers: ['db'], autoCompactWindow: FULL_WINDOW_TOKENS });
  });
});

describe('whether the user decided about compaction in Claude Code', () => {
  it('is not so on a plain install', () => {
    expect(decidesOwnCompaction(dirs().claudeDir, {})).toBe(false);
    expect(decidesOwnCompaction(dirs().claudeDir, { DISABLE_AUTO_COMPACT: '0' })).toBe(false);
  });

  it.each([
    ['a window in the settings', 'settings.json', { autoCompactWindow: 300_000 }, {}],
    ['compacting switched off', 'settings.json', { autoCompactEnabled: false }, {}],
    ['compacting switched off where the CLI kept it before', '.claude.json', { autoCompactEnabled: false }, {}],
    ['a variable in the settings', 'settings.json', { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' } }, {}],
    ['a variable of the server', 'settings.json', {}, { DISABLE_AUTO_COMPACT: '1' }],
  ])('is so with %s', (_name, file, content, env) => {
    const { claudeDir } = dirs();
    writeFileSync(join(claudeDir, file), JSON.stringify(content));
    expect(decidesOwnCompaction(claudeDir, env)).toBe(true);
  });
});

describe('the window a turn is measured against', () => {
  it('is what the CLI says it compacts against, and unknown when it does not answer', async () => {
    const answering = { getContextUsage: async () => ({ totalTokens: 5, rawMaxTokens: 400_000 }) } as any;
    expect(await measureContextUsed(answering, 1)).toEqual({ tokens: 5, compactWindow: 400_000 });
    const refusing = { getContextUsage: async () => { throw new Error('old'); } } as any;
    expect(await measureContextUsed(refusing, 1)).toEqual({ tokens: 1, compactWindow: null });
  });
});
