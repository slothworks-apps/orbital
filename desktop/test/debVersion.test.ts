import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
// The `orbital` package's Version comes from here (scripts/apt-repo.mjs).
// @ts-expect-error -- a plain script with no type declarations
import { debVersion as aptDebVersion } from '../../scripts/apt-repo.mjs';

const require = createRequire(import.meta.url);
const { debVersion } = require('../build/debVersion.cjs') as { debVersion: (v: string) => string };
const linuxConfig = require('../electron-builder.linux.cjs') as { deb: { depends: string[] } };
const { version } = require('../package.json') as { version: string };

describe('debVersion', () => {
  it('maps a prerelease the way the apt repository names orbital', () => {
    expect(debVersion('0.55.0-beta.1')).toBe('0.55.0~beta.1');
    expect(aptDebVersion('0.55.0-beta.1')).toBe('0.55.0~beta.1');
    for (const v of ['0.55.0', '0.55.0-beta.1', '1.0.0-rc.2-x']) expect(debVersion(v)).toBe(aptDebVersion(v));
  });

  it('is what electron-builder gives orbital-desktop’s own Version (`-` → `~`)', () => {
    // LinuxTargetHelper.getSanitizedVersion('deb'): version.replace(/-/g, '~').
    expect(debVersion('0.55.0-beta.1')).toBe('0.55.0-beta.1'.replace(/-/g, '~'));
  });

  it('is the version orbital-desktop depends on', () => {
    expect(linuxConfig.deb.depends).toContain(`orbital (= ${debVersion(version)})`);
  });
});
