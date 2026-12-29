import type { ProviderModel } from '@orbital/shared/providers';
import { everyPage, model, record } from './protocol.js';
import type { RpcClient } from './rpc.js';

/** The models Codex offers in its own picker, with the efforts each takes. */
export const readModels = (rpc: RpcClient): Promise<ProviderModel[]> => everyPage(rpc, 'model/list', model);

/** Whether Codex needs a login it does not have. One with a model provider of its own may need none. */
export async function lacksLogin(rpc: RpcClient): Promise<boolean> {
  const answer = record(await rpc.call('account/read', { refreshToken: false }));
  return answer?.requiresOpenaiAuth === true && !answer.account;
}
