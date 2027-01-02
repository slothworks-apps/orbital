import { AlertsService } from '../src/alerts/service.js';
import { browserSessionTools } from '../src/browser/tool.js';
import { HarnessService } from '../src/harness/service.js';
import { NotesService } from '../src/notes/service.js';
import { ProgressService } from '../src/progress/service.js';
import { mergeSessionTools } from '../src/providers/tools.js';
import { proposeTools } from '../src/standing/tools.js';
import { ViewsService } from '../src/views/service.js';

/** Every tool Orbital has, as a session gets it with all the features on. */
export function everyTool(sessionId: string) {
  const on = { isEnabled: () => true } as any;
  const harness = new HarnessService(on);
  // Its start tool is there only with a template to start.
  harness.listTemplates = () => [{ id: 1, name: 'Release', description: '', inputs: [], steps: [], agentStart: 'offer' } as any];
  return {
    spawn: async () => ({ sessionId: 'child', cwd: '/p' }),
    keeper: { list: () => [], archive: async () => [] },
    control: async () => ({ statusCode: 200, body: '{}' }),
    extra: mergeSessionTools(
      harness.tools(sessionId, '/p'),
      browserSessionTools({ enabled: () => true, capture: async () => ({ ok: false, reason: 'timeout' }) } as any),
      new ProgressService({ ...on, frozenAt: () => null }).sessionTools(sessionId, true),
      new ViewsService(on).sessionTools(sessionId),
      new NotesService(on).sessionTools(sessionId),
      new AlertsService(on).sessionTools(sessionId),
      proposeTools({} as any, sessionId, { cwd: '/p', claudeDirId: 1 }),
    ),
  };
}
