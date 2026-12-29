import { listPage, model, type CodexModel } from './protocol.js';
import type { RpcClient } from './rpc.js';

/** More pages than any list of models has: a Codex that never says it is over must not be asked forever. */
const MAX_PAGES = 20;

/** The models Codex offers in its own picker, with the efforts each takes. */
export async function readModels(rpc: RpcClient): Promise<CodexModel[]> {
  const models: CodexModel[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page: ReturnType<typeof listPage<CodexModel>> = listPage(await rpc.call('model/list', cursor !== null ? { cursor } : {}), model);
    if (!page) throw new Error('Codex answered with no models');
    models.push(...page.data);
    cursor = page.next;
    if (cursor === null) break;
  }
  return models;
}
