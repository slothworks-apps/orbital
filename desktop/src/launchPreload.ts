import { contextBridge, ipcRenderer } from 'electron';

// The launch window's one button (`lib/launchState`): main copies the command
// or tries again, and answers what it did.
contextBridge.exposeInMainWorld('orbitalLaunch', {
  act(): Promise<unknown> {
    return ipcRenderer.invoke('launch-action');
  },
});
