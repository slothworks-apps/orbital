// The Linux build's config: electron-builder.yml, plus the package's
// dependencies, which name the version and so cannot be written in YAML —
// electron-builder does not expand macros in `depends`.
//
// `orbital-desktop` depends on exactly its own version of `orbital`, the
// server it runs, so apt installs and upgrades the two together (spec
// 2026-12-12-windows-and-linux-desktop-design § Linux: the orbital-desktop
// package). Setting `depends` replaces electron-builder's defaults, so they
// are listed here too (app-builder-lib FpmTarget `getDefaultDepends("deb")`).
const { version } = require('./package.json');
// `orbital`'s Version is the Debian form of the version (`-` → `~`), and so
// is the one electron-builder gives this package.
const { debVersion } = require('./build/debVersion.cjs');

const ELECTRON_DEB_DEPENDS = [
  'libgtk-3-0',
  'libnotify4',
  'libnss3',
  'libxss1',
  'libxtst6',
  'xdg-utils',
  'libatspi2.0-0',
  'libuuid1',
  'libsecret-1-0',
];

module.exports = {
  extends: './electron-builder.yml',
  deb: {
    depends: [...ELECTRON_DEB_DEPENDS, `orbital (= ${debVersion(version)})`],
  },
};
