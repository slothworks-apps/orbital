import type { ToolServerCall, ToolServerOptions } from '../../src/providers/toolServer.js';
import type { SessionTools } from '../../src/providers/tools.js';
import { ASK_USER_TOOL } from '../../src/providers/codex/questions.js';

/** The driver's own tools, which need nothing but the driver. Orbital's others answer with a stand-in. */
export const RUN_FOR_REAL: ReadonlySet<string> = new Set([ASK_USER_TOOL]);

/** Runs a tool as Orbital's tool server does. */
export async function callTool(tools: SessionTools['tools'], opts: ToolServerOptions | undefined, call: ToolServerCall): Promise<object> {
  const tool = tools.find(({ name }) => name === call.name);
  if (!tool) throw new Error(`no tool ${call.name}`);
  const { id, subagent } = opts?.identify?.(call) ?? { subagent: true };
  const refusal = tool.beforeCall?.({ id: id ?? '', input: call.args, subagent }) ?? null;
  if (refusal !== null) return { content: [{ type: 'text', text: refusal }], isError: true };
  return tool.handler(call.args as never, id !== undefined ? { id } : {});
}
