import type { ProviderModel } from '@orbital/shared/providers';
import { everyPage, model } from './protocol.js';
import type { RpcClient } from './rpc.js';

/** The models Codex offers in its own picker, with the efforts each takes. */
export const readModels = (rpc: RpcClient): Promise<ProviderModel[]> => everyPage(rpc, 'model/list', model);
