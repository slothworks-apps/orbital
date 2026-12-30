import type { HelperAnswer, HelperQuery } from '../types.js';
import { failureText } from './items.js';
import { readModels } from './models.js';
import { READ_ONLY } from './modes.js';
import { cheapestOf } from './prices.js';
import { connect, greet, letGo, whileStarting, type StartAppServer } from './process.js';
import { notification, openThread, record, type Turn } from './protocol.js';
import type { RpcClient } from './rpc.js';

/**
 * Orbital's own questions about a session, asked of Codex, never of another
 * provider's model (adr orbitals-own-questions-go-to-the-sessions-provider).
 * Each has a process of its own for as long as it takes and a thread that is
 * never written down, so it is in no list and nobody's conversation gains
 * anything from it.
 */

/** What Codex has to act with, beside its commands. What an answer is made of is in the question. */
const TOOLS = [
  'goals', 'sleep_tool', 'current_time_reminder', 'code_mode_host', 'apps', 'plugins', 'hooks', 'memories', 'image_generation',
  'tool_suggest', 'browser_use', 'computer_use', 'model_catalog_lookup', 'model_catalog_in_context', 'skill_mcp_dependency_install',
];
const COMMANDS = ['shell_tool', 'unified_exec', 'view_image'];

/** Codex's word for thinking little, which not every model takes. */
const LOW = 'low';

const off = (names: string[]) => Object.fromEntries(names.map((name) => [name, false]));

/** Codex adds what a thread brings to what the user has, so every MCP server has to be switched off by its name. */
async function configOf(rpc: RpcClient, cwd: string | undefined, looksAround: boolean) {
  const answer = record(await rpc.call('config/read', { includeLayers: false, ...(cwd !== undefined ? { cwd } : {}) }));
  const servers = Object.keys(record(record(answer?.config)?.mcp_servers) ?? {});
  return {
    web_search: 'disabled',
    // The instructions of the project are for the agent that works in it.
    project_doc_max_bytes: 0,
    include_permissions_instructions: looksAround,
    include_environment_context: looksAround,
    features: { ...off([...TOOLS, ...(looksAround ? [] : COMMANDS)]), multi_agent_v2: { enabled: false } },
    agents: { enabled: false },
    skills: { include_instructions: false },
    mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
  };
}

/** A model for a small question, thinking as little as it can be told to. */
async function smallOne(rpc: RpcClient): Promise<{ model: string | null; effort?: string }> {
  const models = await readModels(rpc);
  const model = cheapestOf(models.map(({ id }) => id));
  const low = models.find(({ id }) => id === model)?.efforts.some(({ id }) => id === LOW);
  return { model, ...(low ? { effort: LOW } : {}) };
}

async function open(rpc: RpcClient, query: HelperQuery, model: string | null): Promise<string> {
  const { cwd, systemPrompt, copyOf, looksAround = false } = query;
  const options = {
    ephemeral: true, permissions: READ_ONLY, approvalPolicy: 'never', config: await configOf(rpc, cwd, looksAround),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(model !== null ? { model } : {}),
    ...(systemPrompt !== undefined ? { baseInstructions: systemPrompt } : {}),
    // Without an environment there is nowhere to run anything.
    ...(looksAround ? {} : { environments: [] }),
  };
  const thread = openThread(await (copyOf !== undefined
    ? rpc.call('thread/fork', { ...options, threadId: copyOf, excludeTurns: true })
    : rpc.call('thread/start', options)));
  if (!thread) throw new Error('Codex answered with no conversation');
  return thread.id;
}

/** What the asker chose itself. */
const picked = ({ model, effort }: HelperQuery): { model?: string | null; effort?: string } =>
  ({ ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) });

export async function askCodex(start: StartAppServer, query: HelperQuery): Promise<HelperAnswer> {
  const { signal } = query;
  if (signal?.aborted) return { ok: false, error: 'It was cancelled.' };
  let threadId: string | null = null;
  let said = '';
  let over: (turn: Turn) => void = () => {};
  const ended = new Promise<Turn>((resolve) => { over = resolve; });
  const { rpc, server } = connect(start, {
    notification: (method, params) => {
      const about = notification(method, params);
      if (!about || about.threadId !== threadId) return;
      // The last thing it says is the answer; what comes before is about how it gets there.
      if (about.method === 'item/completed' && about.item.type === 'agentMessage') said = about.item.text;
      if (about.method === 'turn/completed') over(about.turn);
    },
    // It has nobody to ask.
    request: () => null,
  });
  const cancel = () => server.kill();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await greet(rpc);
    const { model = null, effort } = query.small ? { ...await smallOne(rpc), ...picked(query) } : picked(query);
    threadId = await whileStarting('the conversation', open(rpc, query, model));
    await rpc.call('turn/start', {
      threadId, input: [{ type: 'text', text: query.prompt, text_elements: [] }],
      ...(effort !== undefined ? { effort } : {}),
    });
    const turn = await Promise.race([ended, server.exited]);
    if ('why' in turn) return { ok: false, error: signal?.aborted ? 'It was cancelled.' : turn.why };
    if (turn.status !== 'completed') return { ok: false, error: failureText(turn) };
    return { ok: true, text: said.trim() };
  } catch (error) {
    if (signal?.aborted) return { ok: false, error: 'It was cancelled.' };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (signal?.aborted) server.kill();
    else letGo(server);
  }
}
