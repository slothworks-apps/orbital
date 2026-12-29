import type { ProviderModel } from '@orbital/shared/providers';
import { listPage, model, record } from './protocol.js';
import type { RpcClient } from './rpc.js';

/** More pages than any list of models has: a Codex that never says it is over must not be asked forever. */
const MAX_PAGES = 20;

/** The models Codex offers in its own picker, with the efforts each takes. */
export async function readModels(rpc: RpcClient): Promise<ProviderModel[]> {
  const models: ProviderModel[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page: ReturnType<typeof listPage<ProviderModel>> = listPage(await rpc.call('model/list', cursor !== null ? { cursor } : {}), model);
    if (!page) throw new Error('Codex answered with no models');
    models.push(...page.data);
    cursor = page.next;
    if (cursor === null) break;
  }
  return models;
}

/** Whether Codex needs a login it does not have. One with a model provider of its own may need none. */
export async function lacksLogin(rpc: RpcClient): Promise<boolean> {
  const answer = record(await rpc.call('account/read', { refreshToken: false }));
  return answer?.requiresOpenaiAuth === true && !answer.account;
}
