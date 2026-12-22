import { contextBridge, ipcRenderer } from 'electron';

// The launch window's buttons (`lib/launchState`): main copies a command,
// tries again, quits, or takes the distribution picked, and answers what it
// did. Main reads the request against the page it showed (`parseLaunchRequest`).
contextBridge.exposeInMainWorld('orbitalLaunch', {
  act(request: unknown): Promise<unknown> {
    return ipcRenderer.invoke('launch-action', request);
  },
});
