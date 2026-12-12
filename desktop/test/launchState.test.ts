import { describe, expect, it } from 'vitest';
import { launchPage, launchPageUrl, launchView } from '../src/lib/launchState';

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
