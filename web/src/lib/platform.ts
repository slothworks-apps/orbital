/**
 * Which system this page runs on, and how the desktop app reaches its server
 * (spec 2026-12-12-windows-and-linux-desktop-design § What the web app
 * learns). The desktop preload says both; a bridge without `platform` is a
 * Mac shell older than the question, and a browser is sniffed from
 * `navigator`.
 *
 * Read lazily and kept: the preload runs before the page, so the answer never
 * changes while it lives. Tests set it with `setPlatformForTests`.
 */

export type Platform = 'darwin' | 'win32' | 'linux'
export type ServerHost = 'bundled' | 'package' | 'wsl'

type PlatformBridge = { platform?: unknown; serverHost?: unknown; wslDistro?: unknown }

function bridge(): PlatformBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as { orbitalDesktop?: PlatformBridge }).orbitalDesktop
}

function isPlatform(value: unknown): value is Platform {
  return value === 'darwin' || value === 'win32' || value === 'linux'
}

/** `navigator.userAgentData` / `navigator.platform`, for a browser. */
export function sniffPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'linux'
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
  const name = (uaData?.platform || navigator.platform || '').toLowerCase()
  if (name.includes('mac')) return 'darwin'
  if (name.includes('win')) return 'win32'
  return 'linux'
}

/** The platform from a bridge's value; exported for its test. */
export function platformFrom(desktop: PlatformBridge | undefined, sniffed: () => Platform): Platform {
  if (desktop) return isPlatform(desktop.platform) ? desktop.platform : 'darwin'
  return sniffed()
}

let cached: Platform | null = null

/** The system this page runs on. */
export function platform(): Platform {
  cached ??= platformFrom(bridge(), sniffPlatform)
  return cached
}

export function isMac(): boolean {
  return platform() === 'darwin'
}

/** Overrides the platform for a test; `null` reads it again. */
export function setPlatformForTests(value: Platform | null): void {
  cached = value
}

/** How the desktop app runs its server; null in a browser and in a shell older than the question. */
export function serverHost(): ServerHost | null {
  const value = bridge()?.serverHost
  return value === 'bundled' || value === 'package' || value === 'wsl' ? value : null
}

/** The WSL distribution the server runs in, under `wsl` only. */
export function wslDistro(): string | null {
  if (serverHost() !== 'wsl') return null
  const value = bridge()?.wslDistro
  return typeof value === 'string' && value ? value : null
}

/** What this device is called in a label that names it: "Mac", or "computer" off the Mac. */
export function deviceNoun(p: Platform = platform()): string {
  return p === 'darwin' ? 'Mac' : 'computer'
}

/** "this Mac", or "this computer" off the Mac — wording about the device the page runs on. */
export function thisDevice(p: Platform = platform()): string {
  return `this ${deviceNoun(p)}`
}

/** "This Mac", capitalised. */
export function ThisDevice(p: Platform = platform()): string {
  return `This ${deviceNoun(p)}`
}

/** The operating system by name: macOS, Windows, Linux. */
export function systemName(p: Platform = platform()): string {
  if (p === 'win32') return 'Windows'
  if (p === 'linux') return 'Linux'
  return 'macOS'
}

/** "Show in Finder", "Show in Explorer", "Show in Files". */
export function showInFolderLabel(p: Platform = platform()): string {
  return `Show in ${fileManagerName(p)}`
}

/** The system's file manager, as "Show in …" names it. */
export function fileManagerName(p: Platform = platform()): string {
  if (p === 'win32') return 'Explorer'
  if (p === 'linux') return 'Files'
  return 'Finder'
}
