import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { zstdDecompressSync } from 'node:zlib';

/**
 * A made-up model behind the real Codex: the part of OpenAI's Responses API
 * Codex speaks, on localhost, with an MCP server beside it. Codex takes a
 * model provider at any address, so everything but the model's own judgement
 * runs without an account and without the network.
 */

/** One thing the model does in an answer. */
export type Part =
  | { say: string }
  | { think: string }
  /** Begins to say this, and never comes to the end. */
  | { sayForever: string }
  | { call: string; args: Record<string, unknown>; namespace?: string }
  | { patch: string }
  | { search: string }
  /** Before anything after it. */
  | { wait: number }
  /** What the answer says the context holds, instead of the usual number. */
  | { tokens: number }
  /** The same with everything that is counted apart, the output included. */
  | { took: { input: number; cached: number; written: number; output: number; reasoning: number } }
  /** How much of the plan's 5-hour window is used by now, as an account's answers say it. */
  | { used: number }
  /** Instead of an answer: the server refuses. */
  | { refuse: number; body: unknown };

export interface Asked {
  /** The user's last words. */
  user: string;
  /** The results of tools given since: empty for the first request of a turn. */
  results: string[];
  model: string;
  effort: string | undefined;
  images: number;
  /** The subagent that asks, by its path; undefined for the main loop. */
  agent: string | undefined;
  /** What it could call, by name. */
  tools: string[];
  /** All of the request, for what it must not hold. */
  whole: string;
}

export type Model = (asked: Asked) => Part[];

/** Of each request, so the reading of the context can be checked. */
const TOKENS = { input: 1000, output: 10 };

/** One pixel. */
export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const PIECE_MS = 5;
const DRAWING_MS = 300;
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** The text of what is in a message or a tool's result, in any of the shapes Codex sends. */
function textIn(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textIn).join('\n');
  return typeof value === 'object' && value !== null && 'text' in value ? String(value.text) : '';
}

const toolNames = (tools: any[], within = ''): string[] => tools.flatMap((tool) =>
  (tool.type === 'namespace' ? toolNames(tool.tools, `${tool.name}.`) : [`${within}${tool.name ?? tool.type}`]));

function readRequest(body: any): Asked {
  const input = body.input as any[];
  const at = input.map((item) => item.role === 'user').lastIndexOf(true);
  const content = (input[at]?.content ?? []) as any[];
  return {
    user: textIn(content.filter((part) => part.type === 'input_text')),
    agent: input.find((item) => item.type === 'agent_message' && item.recipient !== '/root')?.recipient,
    images: content.filter((part) => part.type === 'input_image').length,
    results: input.slice(at + 1).filter((item) => /_output$/.test(String(item.type))).map((item) => textIn(item.output)),
    model: String(body.model),
    effort: body.reasoning?.effort,
    tools: toolNames(body.tools ?? []),
    whole: JSON.stringify(body),
  };
}

/** When the window of an account that is used up begins anew, in Unix seconds. */
export const resetAt = (): number => Math.floor(Date.now() / 1000) + 3600;

async function answer(parts: Part[], n: number, res: ServerResponse): Promise<void> {
  const used = parts.find((part) => 'used' in part);
  const plan = used ? {
    'x-codex-primary-used-percent': String(used.used), 'x-codex-primary-window-minutes': '300', 'x-codex-primary-reset-at': String(resetAt()),
  } : {};
  const refusal = parts.find((part) => 'refuse' in part);
  if (refusal) {
    res.writeHead(refusal.refuse, { 'content-type': 'application/json', ...plan }).end(JSON.stringify(refusal.body));
    return;
  }
  const send = (type: string, fields: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  const response = { id: `resp_${n}` };
  res.writeHead(200, { 'content-type': 'text/event-stream', ...plan });
  send('response.created', { response });
  let index = 0;
  let took = { input: TOKENS.input * n, cached: 0, written: 0, output: TOKENS.output, reasoning: 0 };
  for (const part of parts) {
    if ('wait' in part) {
      await pause(part.wait);
      continue;
    }
    if ('used' in part) continue;
    if ('tokens' in part) {
      took = { ...took, input: part.tokens };
      continue;
    }
    if ('took' in part) {
      took = part.took;
      continue;
    }
    const at = { output_index: index };
    const id = `${n}_${index}`;
    index += 1;
    const done = (item: object) => send('response.output_item.done', { ...at, item });
    if ('say' in part || 'sayForever' in part) {
      const text = 'say' in part ? part.say : part.sayForever;
      const item = { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text }] };
      send('response.output_item.added', { ...at, item: { ...item, content: [] } });
      for (const piece of text.split(/(?<= )/)) {
        send('response.output_text.delta', { ...at, item_id: item.id, content_index: 0, delta: piece });
        await pause(PIECE_MS);
      }
      if ('sayForever' in part) return;
      done(item);
    } else if ('think' in part) {
      const summary = part.think.split('\n\n').map((text) => ({ type: 'summary_text', text }));
      const item = { type: 'reasoning', id: `rs_${id}`, summary, encrypted_content: null };
      send('response.output_item.added', { ...at, item: { ...item, summary: [] } });
      for (const [i, { text }] of summary.entries()) {
        send('response.reasoning_summary_part.added', { ...at, item_id: item.id, summary_index: i, part: { type: 'summary_text', text: '' } });
        send('response.reasoning_summary_text.delta', { ...at, item_id: item.id, summary_index: i, delta: text });
        await pause(PIECE_MS);
      }
      done(item);
    } else if ('call' in part) {
      done({
        type: 'function_call', call_id: `call_${id}`, name: part.call, arguments: JSON.stringify(part.args),
        ...(part.namespace !== undefined ? { namespace: part.namespace } : {}),
      });
    } else if ('patch' in part) {
      done({ type: 'custom_tool_call', call_id: `call_${id}`, name: 'apply_patch', input: part.patch });
    } else if ('search' in part) {
      done({ type: 'web_search_call', id: `ws_${id}`, status: 'completed', action: { type: 'search', query: part.search } });
    }
  }
  send('response.completed', {
    response: {
      ...response,
      usage: {
        input_tokens: took.input, input_tokens_details: { cached_tokens: took.cached, cache_write_tokens: took.written },
        output_tokens: took.output, output_tokens_details: { reasoning_tokens: took.reasoning }, total_tokens: took.input + took.output,
      },
    },
  });
  res.end();
}

/** Runs a tool for real; null for one that only answers here. */
export type CallTool = (name: string, args: unknown, meta: Record<string, unknown> | undefined) => Promise<object> | null;

/** As much of MCP as a client needs to list tools and call them. Every other call answers with its own name and a picture. */
async function mcpAnswer({ method, params }: { method: string; params?: any }, tools: readonly string[], call: CallTool): Promise<object> {
  switch (method) {
    case 'initialize':
      return { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'orbital', version: '1' } };
    case 'tools/list':
      return { tools: tools.map((name) => ({ name, description: `Does ${name}`, inputSchema: { type: 'object', additionalProperties: true } })) };
    case 'tools/call':
      return await call(params.name, params.arguments, params._meta) ??
        { content: [{ type: 'text', text: `${params.name} ran` }, { type: 'image', data: PNG, mimeType: 'image/png' }] };
    default:
      return {};
  }
}

export interface ModelServer {
  port: number;
  /** The tools the MCP server has from here on, under the one token it takes. */
  serveTools(names: readonly string[], token: string, call: CallTool): void;
  close(): void;
}

export async function startModel(model: Model): Promise<ModelServer> {
  let requests = 0;
  let tools: readonly string[] = [];
  let token = '';
  let call: CallTool = () => null;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => { chunks.push(chunk); });
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      // With an account Codex sends them so.
      const body = (req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(raw) : raw).toString('utf8');
      const json = (value: object) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value)); };
      const origin = `http://${req.headers.host}`;
      if (req.url?.startsWith(OPEN_MCP)) {
        if (req.method !== 'POST') return void res.writeHead(405).end();
        const message = JSON.parse(body);
        if (message.id === undefined) return void res.writeHead(202).end();
        return void mcpAnswer(message, ['look', 'touch'], () => null).then((result) => json({ jsonrpc: '2.0', id: message.id, result }));
      }
      if (req.url?.includes('oauth-protected-resource')) return json({ resource: `${origin}${LOCKED_MCP}`, authorization_servers: [origin] });
      if (req.url?.includes('.well-known/')) {
        return json({
          issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`,
          response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], grant_types_supported: ['authorization_code'],
        });
      }
      if (req.url === '/register') return void res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ ...JSON.parse(body), client_id: 'client' }));
      if (req.url?.startsWith(LOCKED_MCP)) {
        return void res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` }).end();
      }
      if (req.url?.startsWith('/mcp')) {
        if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
        if (req.method !== 'POST') return void res.writeHead(405).end();
        const message = JSON.parse(body);
        if (message.id === undefined) return void res.writeHead(202).end();
        return void mcpAnswer(message, tools, call).then((result) => json({ jsonrpc: '2.0', id: message.id, result }));
      }
      if (req.url?.endsWith('/images/generations')) {
        if (!body.includes('forbidden')) return void pause(DRAWING_MS).then(() => json({ created: 1, data: [{ b64_json: PNG }] }));
        return void res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Not this one.' } }));
      }
      if (!req.url?.includes('/responses')) return void res.writeHead(404).end();
      requests += 1;
      void answer(model(readRequest(JSON.parse(body))), requests, res);
    });
  });
  // With an account Codex tries a WebSocket first. This sends it back at once.
  server.on('upgrade', (_req, socket) => { socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n'); });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    port: (server.address() as AddressInfo).port,
    serveTools: (names, given, run) => { tools = names; token = given; call = run; },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** MCP servers as a user has them: one anybody can use, and one that wants a login. */
const OPEN_MCP = '/open-mcp';
const LOCKED_MCP = '/locked-mcp';

export const usersMcpServers = (port: number): string => `
[mcp_servers.open]
url = "http://127.0.0.1:${port}${OPEN_MCP}"

[mcp_servers.locked]
url = "http://127.0.0.1:${port}${LOCKED_MCP}"

[mcp_servers.broken]
command = "/nowhere/to/be/found"
`;

/** The configuration that has Codex use the made-up model and nothing else; `account`: where it logs in to. */
export function configFor(port: number, account?: string): string {
  return `
model = "gpt-6-luna"
${account === undefined ? 'model_provider = "made-up"' : `openai_base_url = "http://127.0.0.1:${port}/v1"\nchatgpt_base_url = "${account}/backend-api/"`}
check_for_update_on_startup = false

[analytics]
enabled = false

[features]
plugins = false

[model_providers.made-up]
name = "made-up"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
env_key = "MADE_UP_KEY"
supports_websockets = false
stream_max_retries = 1
request_max_retries = 0
`;
}
