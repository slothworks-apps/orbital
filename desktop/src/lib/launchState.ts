/**
 * The plain windows the shell shows before the map when the server cannot
 * start (spec 2026-12-12-windows-and-linux-desktop-design § Launch states):
 * one sentence and, where one exists, one action. No design of their own —
 * the system font, the system's colours.
 *
 * The page is built here as a `data:` URL; its one button talks to main
 * through `launchPreload.ts`. Nothing here may import electron.
 */
import { PACKAGE_INSTALL_COMMAND } from './linuxPackage';

export type LaunchState =
  | { kind: 'wsl-missing' }
  | { kind: 'no-distro' }
  | { kind: 'wsl1'; distro: string }
  | { kind: 'install-failed'; output: string }
  | { kind: 'no-answer'; output: string }
  | { kind: 'package-missing' }
  | { kind: 'starting' };

export type LaunchAction = { kind: 'copy'; text: string } | { kind: 'retry' };

export type LaunchView = {
  sentence: string;
  /** What a program printed, shown as it is. */
  output?: string;
  action?: LaunchAction;
};

export function launchView(state: LaunchState): LaunchView {
  switch (state.kind) {
    case 'wsl-missing':
      return {
        sentence: 'Orbital runs its sessions in WSL, which is not installed.',
        action: { kind: 'copy', text: 'wsl --install' },
      };
    case 'no-distro':
      return { sentence: 'WSL has no Linux distribution.', action: { kind: 'copy', text: 'wsl --install -d Ubuntu' } };
    case 'wsl1':
      return { sentence: 'Orbital needs WSL 2.', action: { kind: 'copy', text: `wsl --set-version ${state.distro} 2` } };
    case 'install-failed':
      return {
        sentence: 'Orbital could not install its server in WSL.',
        output: state.output,
        action: { kind: 'retry' },
      };
    case 'no-answer':
      return { sentence: 'Orbital’s server did not answer in time.', output: state.output, action: { kind: 'retry' } };
    case 'package-missing':
      return {
        sentence: 'Orbital’s server package is not installed.',
        action: { kind: 'copy', text: PACKAGE_INSTALL_COMMAND },
      };
    case 'starting':
      return { sentence: 'Starting Orbital…' };
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The page for a view, as HTML. Every text goes through `escapeHtml`: the output comes from another program. */
export function launchPage(view: LaunchView): string {
  const action = view.action;
  const command = action?.kind === 'copy' ? `<code>${escapeHtml(action.text)}</code>` : '';
  const output = view.output ? `<pre>${escapeHtml(view.output)}</pre>` : '';
  const button = !action
    ? ''
    : `<button id="act">${action.kind === 'copy' ? 'Copy command' : 'Try again'}</button>`;
  const doneLabel = action?.kind === 'copy' ? 'Copied' : 'Trying again…';
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Orbital</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
:root { color-scheme: light dark; }
body { font: 14px system-ui, sans-serif; margin: 0; padding: 28px 32px; }
p { font-size: 15px; margin: 0 0 16px; }
code, pre { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
code { display: block; margin: 0 0 16px; }
pre { white-space: pre-wrap; max-height: 240px; overflow: auto; margin: 0 0 16px; opacity: 0.8; }
</style></head>
<body><p>${escapeHtml(view.sentence)}</p>${command}${output}${button}
<script>
var b = document.getElementById('act');
if (b) b.addEventListener('click', function () {
  window.orbitalLaunch.act().then(function (r) { if (r) { b.textContent = ${JSON.stringify(doneLabel)}; b.disabled = r !== 'copied'; } });
});
</script></body></html>`;
}

export function launchPageUrl(view: LaunchView): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(launchPage(view))}`;
}

/** `launch-action`'s answer to the page: what main did. */
export type LaunchActionResult = 'copied' | 'retry' | null;
