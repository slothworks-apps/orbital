import { describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeStats, type PermissionWait } from '../src/stats/compute.js';
import { forStats, readSessionEntries } from '../src/stats/transcript.js';
import { parseTranscript, readTranscriptFile, type TranscriptEntry } from '../src/transcript/parser.js';
import { makeTmpDir } from './tmp.js';

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const jsonl = (entries: unknown[]) => entries.map((e) => `${JSON.stringify(e)}\n`).join('');

const main = [
  { type: 'user', uuid: 'm1', parentUuid: null, timestamp: at(0), message: { role: 'user', content: 'go' } },
  {
    type: 'assistant', uuid: 'm2', parentUuid: 'm1', timestamp: at(1), requestId: 'r1',
    message: { role: 'assistant', model: 'opus', usage: { input_tokens: 5, output_tokens: 6 }, content: [{ type: 'tool_use', id: 'u1', name: 'Agent', input: { description: 'look' } }] },
  },
  { type: 'user', uuid: 'm3', parentUuid: 'm2', timestamp: at(90), toolUseResult: 'done', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'done' }] } },
];

const side = [
  { type: 'user', isSidechain: true, agentId: 'a1', timestamp: at(2), message: { role: 'user', content: 'look around' } },
  {
    type: 'assistant', isSidechain: true, agentId: 'a1', timestamp: at(5), requestId: 's1',
    message: {
      role: 'assistant', model: 'haiku',
      usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 9, cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 5 } },
      content: [{ type: 'text', text: 'x'.repeat(1000) }, { type: 'tool_use', id: 'su1', name: 'Bash', input: { command: 'ls' } }],
    },
  },
  { type: 'user', isSidechain: true, agentId: 'a1', timestamp: at(20), toolUseResult: 'y'.repeat(1000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'su1', content: 'y'.repeat(1000) }] } },
  // Resumed later: the wait in front of this prompt is not work.
  { type: 'user', isSidechain: true, agentId: 'a1', timestamp: at(60), message: { role: 'user', content: [{ type: 'text', text: 'go on' }] } },
  { type: 'api-request-blob', hash: 'h', message: { role: 'user', content: 'z'.repeat(1000) } },
  // A type nobody here knows still says the agent was at work.
  { type: 'new-type', isSidechain: true, agentId: 'a1', timestamp: at(65) },
  { type: 'assistant', isSidechain: true, timestamp: at(70), message: { role: 'assistant', content: [null, { type: 'text', text: 'ok' }] } },
  { type: 'assistant', isSidechain: true, agentId: 'a1', timestamp: at(80), requestId: 's2' },
  { type: 'new-type', isSidechain: true, agentId: 'a1', timestamp: at(82) },
] as unknown as TranscriptEntry[];

describe('forStats', () => {
  it('leaves the stats of a session with subagents as they are from the whole entries', () => {
    // The prompt was raised under another name than the transcript has.
    const waits: PermissionWait[] = [
      { toolUseId: 'su1', agentToolUseId: 'u1', toolName: 'other', shownAt: 0, answeredAt: 3000, outcome: 'allowed' },
    ];
    const whole = [...(main as unknown as TranscriptEntry[]), ...side];
    const stats = computeStats(whole, waits);
    expect(stats.rollup.permissionBreakdown).toHaveProperty('Bash');
    expect(computeStats(whole.map(forStats), waits)).toEqual(stats);
  });

  it('holds nothing of what was said or returned', () => {
    expect(JSON.stringify(side.map(forStats))).not.toMatch(/xxx|yyy|zzz|look around/);
  });
});

describe('readSessionEntries', () => {
  it('sees what a subagent wrote since the last read', () => {
    const dir = makeTmpDir('stats-transcript');
    const path = join(dir, 's.jsonl');
    const agent = join(dir, 's', 'subagents', 'agent-a1.jsonl');
    mkdirSync(join(dir, 's', 'subagents'), { recursive: true });
    writeFileSync(path, jsonl(main));
    writeFileSync(agent, jsonl(side));
    const before = computeStats(readSessionEntries(path)).rollup.subagentTokens;
    appendFileSync(agent, jsonl([
      { type: 'assistant', isSidechain: true, agentId: 'a1', timestamp: at(85), requestId: 's3', message: { role: 'assistant', content: [], usage: { input_tokens: 100 } } },
    ]));
    expect(computeStats(readSessionEntries(path)).rollup.subagentTokens).toBe(before + 100);
  });
});

describe('readTranscriptFile', () => {
  it('reads what parseTranscript does: multi-byte text, blank and broken lines, no newline at the end', () => {
    const text = `${jsonl(main)}\n\r\n{"type":"us\n${JSON.stringify({ type: 'user', message: { role: 'user', content: 'příliš 🚀 \u2028 日本' } })}`;
    const path = join(makeTmpDir('read-transcript'), 's.jsonl');
    writeFileSync(path, text);
    const entries = readTranscriptFile(path);
    expect(entries).toHaveLength(main.length + 1);
    expect(entries).toEqual(parseTranscript(text));
  });
});
