import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AlertsService } from '../src/alerts/service.js';
import { browserSessionTools } from '../src/browser/tool.js';
import { HarnessService } from '../src/harness/service.js';
import { NotesService } from '../src/notes/service.js';
import { ProgressService } from '../src/progress/service.js';
import { queryOptions } from '../src/providers/claude/options.js';
import { claudeSessionTools } from '../src/providers/claude/sessionTools.js';
import { mergeSessionTools, tool } from '../src/providers/tools.js';
import { ViewsService } from '../src/views/service.js';
import { makeTmpDir } from './tmp.js';

/** Every tool Orbital has, as a session gets it with all the features on. */
function everyTool(sessionId: string) {
  const on = { isEnabled: () => true } as any;
  return {
    spawn: async () => ({ sessionId: 'child', cwd: '/p' }),
    keeper: { list: () => [], archive: async () => [] },
    control: async () => ({ statusCode: 200, body: '{}' }),
    extra: mergeSessionTools(
      new HarnessService(on).tools(sessionId),
      browserSessionTools({ enabled: () => true, capture: async () => ({ ok: false, reason: 'timeout' }) } as any),
      new ProgressService({ ...on, frozenAt: () => null }).sessionTools(sessionId, true),
      new ViewsService(on).sessionTools(sessionId),
      new NotesService(on).sessionTools(sessionId),
      new AlertsService(on).sessionTools(sessionId),
    ),
  };
}

/** What Claude is started with, its `orbital` server asked the way the CLI asks it. */
async function asClaudeSeesThem() {
  const options: any = queryOptions(
    { sessionId: 's1', cwd: makeTmpDir('tools-cwd'), permissionMode: 'plan', fork: false, appendix: null, tools: everyTool('s1') },
    { claudeDir: makeTmpDir('tools-claude'), dirEnv: {}, canUseTool: (() => {}) as any },
  );
  const { instance, ...server } = options.mcpServers.orbital;
  const [here, there] = InMemoryTransport.createLinkedPair();
  await instance.connect(there);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(here);
  const { tools } = await client.listTools();
  const { allowedTools, disallowedTools, hooks } = options;
  return { tools, instructions: client.getInstructions(), server, allowedTools, disallowedTools, preToolUse: hooks.PreToolUse.map((h: any) => h.matcher) };
}

/** Without the wording, which may change freely; a property may be called `description`, so only strings go. */
const withoutWords = (tools: unknown) =>
  JSON.parse(JSON.stringify(tools, (key, value) => (key === 'description' && typeof value === 'string' ? undefined : value)));

describe('Orbital\'s tools in a Claude session', () => {
  // Old transcripts are read by these names and inputs, and the CLI's own rules name them too.
  it('keep their names, inputs and flags, and the ones that ask still ask', async () => {
    const { tools, instructions: _words, allowedTools, ...rest } = await asClaudeSeesThem();
    const seen = { tools: withoutWords(tools), allowedTools: [...allowedTools].sort(), ...rest };
    await expect(`${JSON.stringify(seen, null, 2)}\n`).toMatchFileSnapshot('./fixtures/orbital-tools.json');
  });

  it('hands a handler the CLI\'s id of the call and its abort signal', async () => {
    const calls: unknown[] = [];
    const [wrapped] = claudeSessionTools({
      tools: [tool('t', '', {}, async (_args, call) => { calls.push(call); return { content: [] }; }, { asks: true })],
    }).tools;
    const { signal } = new AbortController();
    await wrapped.handler({}, { signal, _meta: { 'claudecode/toolUseId': 'toolu_1' } });
    await wrapped.handler({}, {});
    expect(calls).toEqual([{ id: 'toolu_1', signal }, {}]);
  });
});
