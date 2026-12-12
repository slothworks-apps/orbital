// A version as Debian orders it: `-` becomes `~`, so a prerelease sorts
// before its release (0.55.0~beta.1 < 0.55.0). The same mapping as
// `debVersion` in scripts/apt-repo.mjs, which names the `orbital` package's
// Version, and as electron-builder's own for the deb it builds
// (LinuxTargetHelper `getSanitizedVersion`), which names `orbital-desktop`'s.
// desktop/test/debVersion.test.ts holds the three together.
exports.debVersion = (version) => version.replaceAll('-', '~');
