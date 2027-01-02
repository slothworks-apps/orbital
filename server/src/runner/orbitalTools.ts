import type { SessionTools } from '../providers/tools.js';
import type { DriverTools } from '../providers/types.js';
import { controlTools } from './controlTools.js';
import { archiveSessionTool, listSessionsTool } from './sessionsTools.js';
import { MENTIONS_INSTRUCTIONS, spawnSessionTool } from './spawnTool.js';

/**
 * Everything a session's `orbital` server holds: `spawn_session` when the
 * Runner can spawn, `list_sessions` and `archive_session` when it can look
 * after sessions, `orbital_operations`, `orbital_read` and `orbital_act` when
 * it can call Orbital's own routes, and the tools of the features that are on
 * — the harness's checklist, a progress list's `progress_write`. An isolated
 * session gets the last alone.
 */
export function orbitalTools(sessionId: string, given: DriverTools): SessionTools & { instructions: string } {
  const { extra, getDeviceName, labsOn } = given;
  const { spawn, keeper, control } = extra?.isolated ? {} as DriverTools : given;
  return {
    tools: [
      ...(spawn ? [spawnSessionTool(sessionId, spawn)] : []),
      ...(keeper ? [listSessionsTool(sessionId, keeper), archiveSessionTool(sessionId, keeper)] : []),
      ...(control ? controlTools(sessionId, control, getDeviceName, labsOn) : []),
      ...(extra?.tools ?? []),
    ],
    instructions: [spawn || control ? MENTIONS_INSTRUCTIONS : '', extra?.instructions ?? '']
      .filter((part) => part !== '').join('\n'),
    ...(extra?.disallowedTools ? { disallowedTools: extra.disallowedTools } : {}),
    ...(extra?.asksNobody ? { asksNobody: true } : {}),
    ...(extra?.guardEdit ? { guardEdit: extra.guardEdit } : {}),
    ...(extra?.guardCall ? { guardCall: extra.guardCall } : {}),
  };
}
