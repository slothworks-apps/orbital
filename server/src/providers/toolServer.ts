import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { isInitializeRequest, isJSONRPCRequest } from '@modelcontextprotocol/sdk/types.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { tokenFromBearer, tokenMatches } from '../auth/token.js';
import { ORBITAL_MCP_SERVER } from '../runner/spawnTool.js';
import type { SessionTools } from './tools.js';

/**
 * Orbital's tools for an agent that takes no tools in-process: an MCP server
 * over HTTP on Orbital's own port (adr
 * another-agent-reaches-orbitals-tools-with-a-token-per-run). A token opens
 * the tools it was issued for and nothing else, and the API token opens none.
 */

export const TOOL_SERVER_PATH = '/mcp';

/** The most one request may carry. */
const BODY_LIMIT_BYTES = 1024 * 1024;

/** What of a request the protocol reads. The token stays out of what the tools can see. */
const PROTOCOL_HEADERS = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version'];

export interface IssuedToolServer {
  url: string;
  /** Goes in `Authorization: Bearer`. Never into the agent's environment or onto a command line. */
  token: string;
  /** Ends the token, and aborts what still runs under it. */
  revoke(): void;
}

export interface ToolServerOptions {
  /**
   * Whose call it is, which the protocol does not say. A call the driver
   * cannot place, or one of a driver that places none, counts as a
   * subagent's: what only the main loop may do is refused.
   */
  identify?: (call: ToolServerCall) => CallOrigin | undefined;
}

export interface CallOrigin {
  /** The id its row in the transcript has. Without it a tool that needs to know its row, as `show_view` does, refuses. */
  id?: string;
  /** A subagent makes it, not the session's main loop. */
  subagent: boolean;
}

/** A call as it came over the protocol. */
export interface ToolServerCall {
  name: string;
  args: unknown;
  meta?: Record<string, unknown>;
}

export type IssueToolServer = (sessionId: string, tools: SessionTools, opts?: ToolServerOptions) => IssuedToolServer;

interface Issued {
  sessionId: string;
  token: string;
  tools: SessionTools;
  opts: ToolServerOptions;
  /** The clients that said hello under the token, by the MCP session id each was given. */
  clients: Map<string, WebStandardStreamableHTTPServerTransport>;
}

export class ToolServers {
  private issued = new Set<Issued>();
  private app: FastifyInstance | null = null;

  /** `port`: the one Orbital is to listen on, for a URL given out before it does. */
  constructor(private port: number) {}

  issue: IssueToolServer = (sessionId, tools, opts = {}) => {
    const entry: Issued = { sessionId, token: randomBytes(32).toString('base64url'), tools, opts, clients: new Map() };
    this.issued.add(entry);
    return { url: this.url(), token: entry.token, revoke: () => this.revoke(entry) };
  };

  /** `isAllowedOrigin` is the rule of Orbital's other routes; the Host is checked by the hook all of them share. */
  register(app: FastifyInstance, isAllowedOrigin: (origin: string | undefined) => boolean): void {
    this.app = app;
    app.route({
      method: ['GET', 'POST', 'DELETE'],
      url: TOOL_SERVER_PATH,
      bodyLimit: BODY_LIMIT_BYTES,
      // Before the body is read, so that nobody without a token has one parsed.
      onRequest: async (req, reply) => {
        if (!isAllowedOrigin(req.headers.origin)) return reply.code(403).send({ error: 'origin not allowed' });
        if (!this.holderOf(req)) return reply.code(401).send({ error: 'unauthorized' });
      },
      handler: (req, reply) => this.handle(req, reply),
    });
    // An answer still being waited for would hold the server open.
    app.addHook('preClose', (done) => {
      for (const entry of [...this.issued]) this.revoke(entry);
      done();
    });
  }

  private url(): string {
    const address = this.app?.server.address() as AddressInfo | null | undefined;
    return `http://127.0.0.1:${address?.port ?? this.port}${TOOL_SERVER_PATH}`;
  }

  private revoke(entry: Issued): void {
    this.issued.delete(entry);
    for (const client of entry.clients.values()) void client.close();
    entry.clients.clear();
  }

  private holderOf(req: FastifyRequest): Issued | undefined {
    const token = tokenFromBearer(req.headers.authorization);
    let holder: Issued | undefined;
    for (const entry of this.issued) if (tokenMatches(token, entry.token)) holder = entry;
    return holder;
  }

  private async handle(req: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    // Again, since the token may have ended while the body was coming in.
    const entry = this.holderOf(req);
    if (!entry) return reply.code(401).send({ error: 'unauthorized' });
    // The stream for what a server says unasked: this one never does.
    if (req.method === 'GET') return reply.code(405).header('allow', 'POST, DELETE').send({ error: 'method not allowed' });

    const clientId = req.headers['mcp-session-id'];
    let client: WebStandardStreamableHTTPServerTransport | undefined;
    if (typeof clientId === 'string') {
      client = entry.clients.get(clientId);
      // The protocol's word for "say hello again".
      if (!client) return reply.code(404).send({ error: 'no such MCP session' });
    } else if (req.method === 'POST' && isInitializeRequest(req.body)) {
      client = await this.connect(entry);
    } else {
      return reply.code(400).send({ error: 'not an MCP session' });
    }

    const { raw } = reply;
    const requests = [req.body].flat().filter((m) => isJSONRPCRequest(m));
    // The answer can only go down this connection, so with it gone nobody
    // waits. The protocol itself would let the call run on.
    const abandon = () => {
      if (raw.writableFinished) return;
      for (const { id } of requests) {
        client.onmessage?.({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'The client went away.' } });
      }
    };
    raw.once('close', abandon);

    const headers = new Headers();
    for (const name of PROTOCOL_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    const answer = await client.handleRequest(
      new Request(`http://127.0.0.1${TOOL_SERVER_PATH}`, { method: req.method, headers }),
      { parsedBody: req.body },
    );
    if (raw.destroyed) abandon();

    // Written past Fastify, which holds the headers back until the first
    // byte of the body: a call that waits for the user has none for a while,
    // and the client could not tell it from a server that is not there.
    reply.hijack();
    raw.writeHead(answer.status, Object.fromEntries(answer.headers));
    raw.flushHeaders();
    if (!answer.body) {
      raw.end();
      return;
    }
    // Rejects when the client leaves, which `abandon` has dealt with.
    await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), raw).catch(() => {});
  }

  /** A server for one client. It takes its id, and its place under the token, as it answers the hello. */
  private async connect(entry: Issued): Promise<WebStandardStreamableHTTPServerTransport> {
    const { tools, instructions } = entry.tools;
    const server = new McpServer(
      { name: ORBITAL_MCP_SERVER, version: '1.0.0' },
      instructions ? { instructions } : {},
    );
    for (const tool of tools) {
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: tool.inputSchema },
        async (args: Record<string, unknown>, extra: { signal: AbortSignal; _meta?: Record<string, unknown> }) => {
          const { id, subagent } = entry.opts.identify?.({ name: tool.name, args, meta: extra._meta }) ?? { subagent: true };
          const refusal = tool.beforeCall?.({ id: id ?? '', input: args, subagent }) ?? null;
          if (refusal !== null) return { content: [{ type: 'text' as const, text: refusal }], isError: true };
          return tool.handler(args, { ...(id !== undefined ? { id } : {}), signal: extra.signal });
        },
      );
    }
    const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        // Ended while it was saying hello.
        if (this.issued.has(entry)) entry.clients.set(id, transport);
        else void transport.close();
      },
      onsessionclosed: (id) => { entry.clients.delete(id); },
    });
    await server.connect(transport);
    return transport;
  }
}
