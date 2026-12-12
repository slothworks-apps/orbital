/**
 * Where the `orbital` Linux package puts the server (`scripts/build-deb.mjs`).
 * Off the Mac the shell carries no server and runs this one: directly on
 * Linux, inside WSL on Windows (ADR
 * off-the-mac-the-window-runs-the-packaged-linux-server). POSIX paths on
 * every platform, since on Windows they are paths inside WSL.
 */
export const PACKAGE_LIB = '/usr/lib/orbital';
export const PACKAGE_NODE = `${PACKAGE_LIB}/node`;
export const PACKAGE_SERVER_ENTRY = `${PACKAGE_LIB}/server/index.mjs`;
export const PACKAGE_MIGRATIONS_DIR = `${PACKAGE_LIB}/server/drizzle`;
export const PACKAGE_WEB_DIR = `${PACKAGE_LIB}/web`;
/** The package's version, one line; the Windows shell installs its own `.deb` when this differs. */
export const PACKAGE_VERSION_FILE = `${PACKAGE_LIB}/VERSION`;

/**
 * What the shell needs from the package to start the server; a missing one
 * means `orbital` was removed, and the shell says how to put it back.
 */
export const PACKAGE_REQUIRED_FILES = [PACKAGE_NODE, PACKAGE_SERVER_ENTRY] as const;

export const PACKAGE_INSTALL_COMMAND = 'sudo apt install orbital';
