import { describe, expect, it } from 'vitest';
import { candidateDetail, launchPage, launchPageUrl, launchView, parseLaunchRequest } from '../src/lib/launchState';

describe('launchView', () => {
  it('offers the command each WSL state needs, naming the distribution', () => {
    expect(launchView({ kind: 'wsl-missing' }).action).toEqual({ kind: 'copy', text: 'wsl --install' });
    expect(launchView({ kind: 'no-distro' }).action).toEqual({ kind: 'copy', text: 'wsl --install -d Ubuntu' });
    expect(launchView({ kind: 'wsl1', distro: 'Ubuntu-22.04' }).action).toEqual({
      kind: 'copy',
      text: 'wsl --set-version Ubuntu-22.04 2',
    });
    expect(launchView({ kind: 'package-missing' }).action).toEqual({ kind: 'copy', text: 'sudo apt install orbital' });
  });

  it('shows what a failed install or start printed, with Try again', () => {
    expect(launchView({ kind: 'install-failed', output: 'dpkg: error' })).toMatchObject({
      output: 'dpkg: error',
      action: { kind: 'retry' },
    });
    expect(launchView({ kind: 'no-answer', output: 'x' }).action).toEqual({ kind: 'retry' });
  });

  it('says which step a launch is on, with Quit — but not while dpkg finishes', () => {
    expect(launchView({ kind: 'starting', step: 'wsl' })).toEqual({ sentence: 'Starting WSL…', action: { kind: 'quit' } });
    expect(launchView({ kind: 'starting', step: 'install' }).sentence).toBe('Installing Orbital’s server…');
    expect(launchView({ kind: 'starting', step: 'server' }).sentence).toBe('Starting the server…');
    expect(launchView({ kind: 'starting', step: 'finishing-install' })).toEqual({ sentence: 'Finishing the install…' });
  });

  it('asks for Ubuntu, naming a distribution that has no dpkg', () => {
    expect(launchView({ kind: 'needs-ubuntu' })).toEqual({
      sentence: 'Orbital needs an Ubuntu distribution in WSL.',
      action: { kind: 'copy', text: 'wsl --install -d Ubuntu' },
    });
    expect(launchView({ kind: 'needs-ubuntu', distro: 'Alpine' }).sentence).toContain('Alpine has no dpkg');
  });
});

describe('launchPage', () => {
  it('escapes what another program printed', () => {
    const page = launchPage(launchView({ kind: 'no-answer', output: '<script>alert(1)</script> & "x"' }));
    expect(page).not.toContain('<script>alert(1)');
    expect(page).toContain('&#60;script&#62;alert(1)&#60;/script&#62; &#38; &#34;x&#34;');
  });

  it('is a self-contained data: URL', () => {
    const url = launchPageUrl(launchView({ kind: 'wsl-missing' }));
    expect(url.startsWith('data:text/html;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(url.slice(url.indexOf(',') + 1))).toContain('wsl --install');
  });
});

describe('the distribution chooser', () => {
  const candidates = [
    { name: 'isolated', isDefault: false, answered: true, claude: false, orbital: false, root: true },
    { name: 'Ubuntu', isDefault: true, answered: true, claude: true, orbital: true, root: false },
    { name: 'Debian', isDefault: false, answered: false, claude: false, orbital: false, root: false },
  ];

  it('offers one button per distribution, saying what was found there', () => {
    const view = launchView({ kind: 'choose-distro', candidates });
    expect(view.sentence).toBe('Which Linux distribution should Orbital run in?');
    expect(view.choices).toEqual([
      { distro: 'isolated', detail: 'no Claude Code · runs as root' },
      { distro: 'Ubuntu', detail: 'Claude Code is installed · Orbital’s server is installed · the WSL default' },
      { distro: 'Debian', detail: 'did not answer' },
    ]);
    expect(candidateDetail(candidates[0])).toBe('no Claude Code · runs as root');
  });

  it('offers "Use another distribution" after a failure only when there is another', () => {
    expect(launchView({ kind: 'install-failed', output: 'x', canSwitch: true }).secondary).toEqual({ kind: 'other-distro' });
    expect(launchView({ kind: 'no-answer', output: 'x', canSwitch: true }).secondary).toEqual({ kind: 'other-distro' });
    expect(launchView({ kind: 'install-failed', output: 'x' }).secondary).toBeUndefined();
  });

  it('escapes the names it shows', () => {
    const page = launchPage({ sentence: 's', choices: [{ distro: '<b>', detail: '"x"' }] });
    expect(page).not.toContain('data-distro="<b>"');
    expect(page).toContain('data-distro="&#60;b&#62;"');
  });
});

describe('parseLaunchRequest', () => {
  const chooser = launchView({
    kind: 'choose-distro',
    candidates: [{ name: 'Ubuntu', isDefault: true, answered: true, claude: true, orbital: false, root: false }],
  });
  const failed = launchView({ kind: 'install-failed', output: 'x', canSwitch: true });

  it('takes a button the page on screen has', () => {
    expect(parseLaunchRequest({ button: 'choose', distro: 'Ubuntu' }, chooser)).toEqual({ kind: 'choose', distro: 'Ubuntu' });
    expect(parseLaunchRequest({ button: 'action' }, chooser)).toEqual({ kind: 'action', action: { kind: 'quit' } });
    expect(parseLaunchRequest({ button: 'action' }, failed)).toEqual({ kind: 'action', action: { kind: 'retry' } });
    expect(parseLaunchRequest({ button: 'secondary' }, failed)).toEqual({ kind: 'action', action: { kind: 'other-distro' } });
  });

  it('drops a distribution the chooser did not offer, a button the page lacks, and junk', () => {
    expect(parseLaunchRequest({ button: 'choose', distro: 'docker-desktop' }, chooser)).toBeNull();
    expect(parseLaunchRequest({ button: 'choose', distro: 'Ubuntu' }, failed)).toBeNull();
    expect(parseLaunchRequest({ button: 'secondary' }, chooser)).toBeNull();
    expect(parseLaunchRequest('action', failed)).toBeNull();
    expect(parseLaunchRequest({ button: 'action' }, null)).toBeNull();
  });
});
