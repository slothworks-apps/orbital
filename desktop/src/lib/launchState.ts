/**
 * The plain windows the shell shows before the map when the server cannot
 * start (spec 2026-12-12-windows-and-linux-desktop-design § Launch states):
 * one sentence and, where one exists, one action. No design of their own —
 * the system font, the system's colours.
 *
 * The page is built here as a `data:` URL; its buttons talk to main
 * through `launchPreload.ts`, and main reads what they send with
 * `parseLaunchRequest`. Nothing here may import electron.
 */
import { PACKAGE_INSTALL_COMMAND } from './linuxPackage';
import type { DistroCandidate } from './wsl';

export type LaunchState =
  | { kind: 'wsl-missing' }
  | { kind: 'no-distro' }
  | { kind: 'wsl1'; distro: string }
  /** `canSwitch`: another distribution could be used instead ("Use another distribution"). */
  | { kind: 'install-failed'; output: string; canSwitch?: boolean }
  | { kind: 'no-answer'; output: string; canSwitch?: boolean }
  | { kind: 'choose-distro'; candidates: DistroCandidate[] }
  | { kind: 'package-missing' }
  | { kind: 'needs-ubuntu'; distro?: string }
  | { kind: 'starting'; step: StartingStep };

/**
 * What a launch is doing while there is no map yet: starting WSL, installing
 * the server package, starting the server — and, after Quit was asked for
 * mid-install, letting dpkg finish rather than killing it halfway.
 */
export type StartingStep = 'wsl' | 'install' | 'server' | 'finishing-install';

export type LaunchAction =
  | { kind: 'copy'; text: string }
  | { kind: 'retry' }
  | { kind: 'quit' }
  /** Forget the distribution chosen before and ask again. */
  | { kind: 'other-distro' };

/** One button of the distribution chooser: the name, and what was found there. */
export type LaunchChoice = { distro: string; detail: string };

export type LaunchView = {
  sentence: string;
  /** What a program printed, shown as it is. */
  output?: string;
  action?: LaunchAction;
  /** A second, lesser way out. */
  secondary?: LaunchAction;
  /** The chooser's buttons, one per distribution. */
  choices?: LaunchChoice[];
};

/** What the chooser says it found in a distribution, in a few words. */
export function candidateDetail(candidate: DistroCandidate): string {
  if (!candidate.answered) return ['did not answer', ...(candidate.isDefault ? ['the WSL default'] : [])].join(' · ');
  return [
    candidate.claude ? 'Claude Code is installed' : 'no Claude Code',
    ...(candidate.orbital ? ['Orbital’s server is installed'] : []),
    ...(candidate.isDefault ? ['the WSL default'] : []),
    ...(candidate.root ? ['runs as root'] : []),
  ].join(' · ');
}

const OTHER_DISTRO: LaunchAction = { kind: 'other-distro' };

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
        ...(state.canSwitch ? { secondary: OTHER_DISTRO } : {}),
      };
    case 'no-answer':
      return {
        sentence: 'Orbital’s server did not answer in time.',
        output: state.output,
        action: { kind: 'retry' },
        ...(state.canSwitch ? { secondary: OTHER_DISTRO } : {}),
      };
    case 'choose-distro':
      return {
        sentence: 'Which Linux distribution should Orbital run in?',
        choices: state.candidates.map((c) => ({ distro: c.name, detail: candidateDetail(c) })),
        action: { kind: 'quit' },
      };
    case 'package-missing':
      return {
        sentence: 'Orbital’s server package is not installed.',
        action: { kind: 'copy', text: PACKAGE_INSTALL_COMMAND },
      };
    case 'needs-ubuntu':
      return {
        sentence: state.distro
          ? `Orbital needs an Ubuntu distribution in WSL; ${state.distro} has no dpkg.`
          : 'Orbital needs an Ubuntu distribution in WSL.',
        action: { kind: 'copy', text: 'wsl --install -d Ubuntu' },
      };
    case 'starting':
      return state.step === 'finishing-install'
        ? { sentence: 'Finishing the install…' }
        : { sentence: STARTING[state.step], action: { kind: 'quit' } };
  }
}

const STARTING: Record<Exclude<StartingStep, 'finishing-install'>, string> = {
  wsl: 'Starting WSL…',
  install: 'Installing Orbital’s server…',
  server: 'Starting the server…',
};

const BUTTON: Record<LaunchAction['kind'], { label: string; done: string }> = {
  copy: { label: 'Copy command', done: 'Copied' },
  retry: { label: 'Try again', done: 'Trying again…' },
  quit: { label: 'Quit', done: 'Quitting…' },
  'other-distro': { label: 'Use another distribution', done: 'Choosing…' },
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The page for a view, as HTML. Every text goes through `escapeHtml`: the output comes from another program. */
export function launchPage(view: LaunchView): string {
  const action = view.action;
  const command = action?.kind === 'copy' ? `<code>${escapeHtml(action.text)}</code>` : '';
  const output = view.output ? `<pre>${escapeHtml(view.output)}</pre>` : '';
  const button = (which: 'action' | 'secondary', a: LaunchAction | undefined) =>
    a
      ? `<button data-act="${which}" data-done="${escapeHtml(BUTTON[a.kind].done)}">${escapeHtml(BUTTON[a.kind].label)}</button>`
      : '';
  const choices = (view.choices ?? [])
    .map(
      (c) =>
        `<button class="choice" data-act="choose" data-distro="${escapeHtml(c.distro)}" data-done="${escapeHtml(c.distro)}">` +
        `<b>${escapeHtml(c.distro)}</b><small>${escapeHtml(c.detail)}</small></button>`,
    )
    .join('');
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
button { margin: 0 8px 8px 0; }
.choice { display: block; width: 100%; text-align: left; padding: 8px 12px; }
.choice small { display: block; opacity: 0.7; }
</style></head>
<body><p>${escapeHtml(view.sentence)}</p>${command}${output}${choices}${button('action', action)}${button('secondary', view.secondary)}
<script>
document.querySelectorAll('button[data-act]').forEach(function (b) {
  b.addEventListener('click', function () {
    window.orbitalLaunch.act({ button: b.dataset.act, distro: b.dataset.distro }).then(function (r) {
      if (!r) return;
      if (r === 'copied') { b.textContent = b.dataset.done; return; }
      document.querySelectorAll('button').forEach(function (x) { x.disabled = true; });
    });
  });
});
</script></body></html>`;
}

export function launchPageUrl(view: LaunchView): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(launchPage(view))}`;
}

/** `launch-action`'s answer to the page: what main did. */
export type LaunchActionResult = 'copied' | 'retry' | 'quit' | 'other-distro' | 'chosen' | null;

/** A press in the launch window, as main acts on it. */
export type LaunchRequest = { kind: 'action'; action: LaunchAction } | { kind: 'choose'; distro: string };

/**
 * `launch-action` as main reads it, against the view on screen: a button
 * that view has, or a distribution it offers. Anything else — a stale page,
 * a name the chooser did not show — is dropped.
 */
export function parseLaunchRequest(payload: unknown, view: LaunchView | null): LaunchRequest | null {
  if (!view || typeof payload !== 'object' || payload === null) return null;
  const { button, distro } = payload as { button?: unknown; distro?: unknown };
  if (button === 'action' && view.action) return { kind: 'action', action: view.action };
  if (button === 'secondary' && view.secondary) return { kind: 'action', action: view.secondary };
  if (button === 'choose' && typeof distro === 'string' && view.choices?.some((c) => c.distro === distro)) {
    return { kind: 'choose', distro };
  }
  return null;
}
