import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkSignedFeed,
  feedUrlFromAppUpdateYml,
  matchesUpdateInfo,
  parseFeed,
  parseUpdateKey,
  verifyFeedSignature,
} from '../src/lib/updateSignature';

const EXE_SHA = 'qrSTuv+/abc==';
const FEED = [
  'version: 0.55.0',
  'files:',
  '  - url: Orbital-Setup-0.55.0.exe',
  `    sha512: ${EXE_SHA}`,
  '    size: 91234567',
  'path: Orbital-Setup-0.55.0.exe',
  `sha512: ${EXE_SHA}`,
  "releaseDate: '2026-12-12T10:00:00.000Z'",
  '',
].join('\n');

const HELD = {
  version: '0.55.0',
  sha512: EXE_SHA,
  files: [{ url: 'Orbital-Setup-0.55.0.exe', sha512: EXE_SHA }],
};

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return { key: parseUpdateKey(pem)!, privateKey, pem };
}

/** What the release publishes as latest.yml.sig: base64 of the raw signature over the bytes. */
function signFeed(bytes: Uint8Array, privateKey: ReturnType<typeof keyPair>['privateKey']): string {
  return sign(null, bytes, privateKey).toString('base64');
}

describe('parseUpdateKey', () => {
  it('takes an ed25519 PEM public key and nothing else', () => {
    expect(keyPair().key.asymmetricKeyType).toBe('ed25519');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(parseUpdateKey(rsa)).toBeNull();
    expect(parseUpdateKey('not a key')).toBeNull();
    expect(parseUpdateKey(null)).toBeNull();
  });
});

describe('verifyFeedSignature', () => {
  const { key, privateKey } = keyPair();
  const bytes = Buffer.from(FEED);

  it('accepts the signature over exactly these bytes, a trailing newline in the .sig file included', () => {
    expect(verifyFeedSignature(bytes, signFeed(bytes, privateKey), key)).toBe(true);
    expect(verifyFeedSignature(bytes, `${signFeed(bytes, privateKey)}\n`, key)).toBe(true);
  });

  it('refuses changed bytes, another key, and anything that is not a signature', () => {
    const signature = signFeed(bytes, privateKey);
    expect(verifyFeedSignature(Buffer.from(FEED.replace('0.55.0', '0.55.1')), signature, key)).toBe(false);
    expect(verifyFeedSignature(bytes, signature, keyPair().key)).toBe(false);
    expect(verifyFeedSignature(bytes, '', key)).toBe(false);
    expect(verifyFeedSignature(bytes, 'not base64!', key)).toBe(false);
    expect(verifyFeedSignature(bytes, Buffer.alloc(32).toString('base64'), key)).toBe(false);
  });
});

describe('parseFeed', () => {
  it('reads the version, the top-level sha512 and every file', () => {
    expect(parseFeed(FEED)).toEqual({
      version: '0.55.0',
      sha512: EXE_SHA,
      files: [{ url: 'Orbital-Setup-0.55.0.exe', sha512: EXE_SHA }],
    });
    expect(parseFeed(FEED.replace(/\n/g, '\r\n'))?.version).toBe('0.55.0');
  });

  it('reads quoted values, and a prerelease', () => {
    expect(parseFeed("version: '0.55.0-beta.1'\nfiles:\n  - url: \"a b.exe\"\n    sha512: x\n")).toEqual({
      version: '0.55.0-beta.1',
      sha512: null,
      files: [{ url: 'a b.exe', sha512: 'x' }],
    });
  });

  it('refuses a feed without a version, or a file without its hash', () => {
    expect(parseFeed('files: []\n')).toBeNull();
    expect(parseFeed('version: 1.0.0\nfiles:\n  - url: a.exe\n    size: 3\n')).toBeNull();
  });
});

describe('matchesUpdateInfo', () => {
  const signed = parseFeed(FEED)!;

  it('holds when electron-updater holds exactly what was signed', () => {
    expect(matchesUpdateInfo(signed, HELD)).toBe(true);
  });

  it('refuses another version, another hash, a file not signed, or no files at all', () => {
    expect(matchesUpdateInfo(signed, { ...HELD, version: '0.55.1' })).toBe(false);
    expect(matchesUpdateInfo(signed, { ...HELD, files: [{ url: 'Orbital-Setup-0.55.0.exe', sha512: 'other' }] })).toBe(false);
    expect(matchesUpdateInfo(signed, { ...HELD, files: [...HELD.files, { url: 'evil.exe', sha512: EXE_SHA }] })).toBe(false);
    expect(matchesUpdateInfo(signed, { ...HELD, files: [{ url: 'Orbital-Setup-0.55.0.exe' }] })).toBe(false);
    expect(matchesUpdateInfo(signed, { ...HELD, files: [] })).toBe(false);
    expect(matchesUpdateInfo(signed, { ...HELD, sha512: 'other' })).toBe(false);
  });
});

describe('checkSignedFeed', () => {
  const { key, privateKey } = keyPair();
  const feed = Buffer.from(FEED);

  it('passes a signed feed naming what is held', () => {
    expect(checkSignedFeed({ key, feed, signature: signFeed(feed, privateKey), held: HELD })).toEqual({ ok: true });
  });

  it('fails a bad signature, and a good one over another update', () => {
    expect(checkSignedFeed({ key, feed, signature: signFeed(Buffer.from('x'), privateKey), held: HELD }).ok).toBe(false);
    const other = checkSignedFeed({ key, feed, signature: signFeed(feed, privateKey), held: { ...HELD, version: '9.9.9' } });
    expect(other.ok).toBe(false);
  });
});

describe('feedUrlFromAppUpdateYml', () => {
  it('reads the generic provider’s url, always ending in a slash, https only', () => {
    expect(feedUrlFromAppUpdateYml('provider: generic\nurl: https://apt.slothworks.io/win/\nupdaterCacheDirName: x\n')).toBe(
      'https://apt.slothworks.io/win/',
    );
    expect(feedUrlFromAppUpdateYml("url: 'https://apt.slothworks.io/win'\n")).toBe('https://apt.slothworks.io/win/');
    expect(feedUrlFromAppUpdateYml('url: http://apt.slothworks.io/win/\n')).toBeNull();
    expect(feedUrlFromAppUpdateYml('provider: github\nowner: x\n')).toBeNull();
    expect(feedUrlFromAppUpdateYml(null)).toBeNull();
  });
});
