import { AlertsService } from '../src/alerts/service.js';
import { browserSessionTools } from '../src/browser/tool.js';
import { HarnessService } from '../src/harness/service.js';
import { NotesService } from '../src/notes/service.js';
import { ProgressService } from '../src/progress/service.js';
import { mergeSessionTools } from '../src/providers/tools.js';
import { ViewsService } from '../src/views/service.js';

/** Every tool Orbital has, as a session gets it with all the features on. */
export function everyTool(sessionId: string) {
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
