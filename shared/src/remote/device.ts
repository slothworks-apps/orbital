/**
 * What a device in a group is (spec 2026-10-16-device-group-design § 1, § 8):
 * its kind, what it does, and which side of a pair opens the channel (§ 5).
 */

import { FORK_IN_CAPABILITY } from '../fork.js';
import { PROVIDERS_CAPABILITY } from '../providers.js';

export type DeviceKind = 'desktop' | 'headless' | 'phone';

/** Named in the hello of a device that can take its group's primary role (`capabilitiesOf`). */
export const HANDOVER_CAPABILITY = 'handover';

/** The first Orbital for Mac (and server) that names `HANDOVER_CAPABILITY`: what a row too old to take the role is told to reach. */
export const HANDOVER_SINCE = '0.51.0';
export type Capability =
  | 'sessions' | 'map' | 'ide' | 'folderPicker' | 'presence' | 'group' | 'settings-sync' | 'handover'
  | typeof FORK_IN_CAPABILITY | typeof PROVIDERS_CAPABILITY;

/**
 * The member of the group a session runs on, as the device showing it names
 * it (spec 2026-10-16-device-group-design § 7); absent on a session of the
 * device itself. `asOf`: when that device last heard from the member, while
 * it shows the member offline (epoch ms); null while it is online.
 */
export type MachineRef = { id: string; name: string; kind: string; os: string; online: boolean; asOf: number | null };

/**
 * The `sessions` event that says a member's state changed — online, offline,
 * renamed: every session with `machine.id` takes `machine`, in one frame
 * rather than an upsert per session. Never sent to a peer: it is about
 * another member.
 */
export type MachineEvent = { event: 'machine'; machine: MachineRef };

/**
 * The first ask id of a channel's responder. The initiator numbers from 1;
 * a blob chunk's id (a 32-bit field) then says on its own whether it
 * answers this side's ask or carries the peer's upload.
 */
export const RESPONDER_FIRST_ID = 2 ** 31;

/**
 * What a kind of device can be asked about or sent, named in its hello
 * (spec 2026-10-16-device-group-design § 1, § 2). `group` is the roster
 * itself: a device that serves anything carries it, so a shipped phone
 * (always `[]`) never takes a group message (`Channel.groups`).
 * `settings-sync`: it shares the group's settings
 * (`SETTINGS_SYNC_CAPABILITY`, spec 2026-10-24-group-shared-settings-design).
 * `handover`: it can take the group's primary role from the primary
 * (`HANDOVER_CAPABILITY`, spec 2026-11-30-hand-over-the-primary-role-design).
 * `fork-in`: it takes a forked session's transcript from another member
 * (spec 2026-11-29-fork-and-handoff-design § On another device).
 * `providers`: it knows sessions on a provider beside Claude (`PROVIDERS_CAPABILITY`).
 */
export function capabilitiesOf(kind: DeviceKind): Capability[] {
  if (kind === 'phone') return [];
  if (kind === 'headless') return ['sessions', 'group', 'settings-sync', 'handover', FORK_IN_CAPABILITY, PROVIDERS_CAPABILITY];
  return ['sessions', 'map', 'ide', 'folderPicker', 'presence', 'group', 'settings-sync', 'handover', FORK_IN_CAPABILITY, PROVIDERS_CAPABILITY];
}

/**
 * Whether this device opens the channel to `peer`. `peer.kind` null: paired
 * through the code of a Mac from before kinds, which only ever answers.
 */
export function initiates(self: { id: string; kind: DeviceKind }, peer: { id: string; kind: string | null }): boolean {
  if (self.kind === 'phone') return true;
  if (peer.kind === 'phone') return false;
  if (peer.kind === null) return true;
  return self.id < peer.id;
}

/** A Node `process.platform` or a Capacitor platform, as a device names its OS. */
export function osName(platform: string): string {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return platform;
}

/** What `ORBITAL_HOST_OS` may name: the OS names `osName` gives a desktop or server platform. */
export const HOST_OS_NAMES: readonly string[] = ['macos', 'windows', 'linux'];

/**
 * The OS this server names as its own: `osName(platform)`, unless the shell
 * that started it says otherwise in `ORBITAL_HOST_OS` — a server in WSL is
 * the Windows member of its group (spec 2026-12-12-windows-and-linux-desktop-design).
 * A value outside `HOST_OS_NAMES` is ignored.
 */
export function hostOsName(platform: string, env: { ORBITAL_HOST_OS?: string }): string {
  const named = env.ORBITAL_HOST_OS;
  return named !== undefined && HOST_OS_NAMES.includes(named) ? named : osName(platform);
}
