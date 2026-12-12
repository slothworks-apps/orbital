/**
 * The Windows update feed is signed (spec 2026-12-12-windows-and-linux-desktop-design
 * § Updates). The installer is unsigned, so electron-updater has nothing to
 * check it against but the `sha512` in the feed's `latest.yml`, which a
 * feed served by anyone else could name for any file. The release therefore
 * publishes `latest.yml.sig` beside it: base64 of a raw ed25519 signature
 * over the exact bytes of `latest.yml`. The app carries the public key
 * (`build/update-key.pub`, PEM SPKI, shipped as the resource
 * `update-key.pub`).
 *
 * Before a download starts, main fetches both files itself, verifies them
 * here, and requires that the signed file names exactly the version and the
 * files electron-updater is about to download (`matchesUpdateInfo`).
 * electron-updater then checks the download against those same sha512s.
 *
 * Nothing here may import electron.
 */
import { createPublicKey, verify, type KeyObject } from 'node:crypto';

export const FEED_FILE = 'latest.yml';
export const FEED_SIGNATURE_FILE = 'latest.yml.sig';
/** The resource the Windows build carries the public key in. */
export const UPDATE_KEY_RESOURCE = 'update-key.pub';

/** A PEM public key as an ed25519 key; null for anything else. */
export function parseUpdateKey(pem: string | null): KeyObject | null {
  if (!pem) return null;
  try {
    const key = createPublicKey(pem);
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch {
    return null;
  }
}

/** Whether `signatureBase64` is the key's ed25519 signature over exactly `bytes`. */
export function verifyFeedSignature(bytes: Uint8Array, signatureBase64: string, key: KeyObject): boolean {
  const text = signatureBase64.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return false;
  const signature = Buffer.from(text, 'base64');
  // ed25519 signatures are always 64 bytes.
  if (signature.length !== 64) return false;
  try {
    return verify(null, bytes, key, signature);
  } catch {
    return false;
  }
}

export type FeedFile = { url: string; sha512: string };
export type FeedInfo = { version: string; sha512: string | null; files: FeedFile[] };

function scalar(raw: string): string {
  const value = raw.trim();
  const quoted = /^(['"])(.*)\1$/.exec(value);
  return quoted ? quoted[2] : value;
}

/**
 * The fields of electron-builder's `latest.yml` that bind a download: the
 * version, the top-level sha512, and each file's url and sha512. Only the
 * shape electron-builder writes is read —
 *
 * ```yaml
 * version: 0.54.0
 * files:
 *   - url: Orbital-Setup-0.54.0.exe
 *     sha512: …
 *     size: 1234
 * path: Orbital-Setup-0.54.0.exe
 * sha512: …
 * ```
 *
 * — and anything else yields null rather than a guess.
 */
export function parseFeed(text: string): FeedInfo | null {
  let version: string | null = null;
  let sha512: string | null = null;
  const files: Partial<FeedFile>[] = [];
  let inFiles = false;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const top = /^([A-Za-z0-9_]+):(.*)$/.exec(line);
    if (top) {
      inFiles = top[1] === 'files';
      if (top[1] === 'version') version = scalar(top[2]);
      if (top[1] === 'sha512') sha512 = scalar(top[2]);
      continue;
    }
    if (!inFiles) continue;
    const item = /^\s+-\s+([A-Za-z0-9_]+):(.*)$/.exec(line);
    if (item) files.push({});
    const field = item ?? /^\s+([A-Za-z0-9_]+):(.*)$/.exec(line);
    if (!field || files.length === 0) continue;
    const current = files[files.length - 1];
    if (field[1] === 'url') current.url = scalar(field[2]);
    if (field[1] === 'sha512') current.sha512 = scalar(field[2]);
  }
  if (!version) return null;
  const complete = files.filter((f): f is FeedFile => !!f.url && !!f.sha512);
  if (complete.length !== files.length) return null;
  return { version, sha512: sha512 || null, files: complete };
}

/** The part of electron-updater's `UpdateInfo` that says what it will download. */
export type HeldUpdateInfo = {
  version: string;
  sha512?: string;
  files?: ReadonlyArray<{ url: string; sha512?: string }>;
};

/**
 * Whether the signed feed names exactly what electron-updater holds: the same
 * version, every file it may download with the same sha512, and the same
 * top-level sha512 where it has one. A file it holds that the signed feed
 * does not name, or names with another hash, refuses the update.
 */
export function matchesUpdateInfo(signed: FeedInfo, held: HeldUpdateInfo): boolean {
  if (signed.version !== held.version) return false;
  const files = held.files ?? [];
  if (files.length === 0) return false;
  for (const file of files) {
    const match = signed.files.find((f) => f.url === file.url);
    if (!match || !file.sha512 || match.sha512 !== file.sha512) return false;
  }
  if (held.sha512 !== undefined && held.sha512 !== signed.sha512) return false;
  return true;
}

export type FeedCheck = { ok: true } | { ok: false; reason: string };

/**
 * The whole check, from the fetched bytes: signature, then contents, then the
 * match with what electron-updater holds. `reason` is for the log.
 */
export function checkSignedFeed(input: {
  key: KeyObject;
  feed: Uint8Array;
  signature: string;
  held: HeldUpdateInfo;
}): FeedCheck {
  if (!verifyFeedSignature(input.feed, input.signature, input.key)) {
    return { ok: false, reason: `${FEED_SIGNATURE_FILE} does not verify ${FEED_FILE} with the app's key` };
  }
  const signed = parseFeed(Buffer.from(input.feed).toString('utf8'));
  if (!signed) return { ok: false, reason: `the signed ${FEED_FILE} could not be read` };
  if (!matchesUpdateInfo(signed, input.held)) {
    return { ok: false, reason: `the signed ${FEED_FILE} names ${signed.version}, not what the updater found (${input.held.version})` };
  }
  return { ok: true };
}

/** The feed's base URL from `app-update.yml` (`url:`), ending in `/`; null when there is none. */
export function feedUrlFromAppUpdateYml(text: string | null): string | null {
  if (!text) return null;
  const match = /^url:(.*)$/m.exec(text.replace(/\r/g, ''));
  if (!match) return null;
  const url = scalar(match[1]);
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return url.endsWith('/') ? url : `${url}/`;
}
