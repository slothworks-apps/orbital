/* global Buffer */
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { test } from 'node:test'
import { signData, verifyData } from './sign-update.mjs'

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    pub: publicKey.export({ type: 'spki', format: 'pem' }),
  }
}

const feed = Buffer.from('version: 0.55.0\npath: Orbital-Setup-0.55.0.exe\nsha512: abc\n')

test('a signature over the exact bytes verifies with the matching public key', () => {
  const { priv, pub } = pair()
  const sig = signData(feed, priv)
  assert.equal(Buffer.from(sig, 'base64').length, 64)
  assert.equal(verifyData(feed, sig, pub), true)
  // As written to latest.yml.sig, with a newline.
  assert.equal(verifyData(feed, `${sig}\n`, pub), true)
})

test('a changed byte, another key or a damaged signature is refused', () => {
  const { priv, pub } = pair()
  const sig = signData(feed, priv)
  const changed = Buffer.from(feed)
  changed[9] ^= 1
  assert.equal(verifyData(changed, sig, pub), false)
  assert.equal(verifyData(feed, sig, pair().pub), false)
  assert.equal(verifyData(feed, sig.slice(4), pub), false)
  assert.equal(verifyData(feed, '', pub), false)
})

test('only ed25519 keys are taken', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  assert.throws(() => signData(feed, privateKey.export({ type: 'pkcs8', format: 'pem' })), /not ed25519/)
  assert.throws(() => verifyData(feed, 'AA==', publicKey.export({ type: 'spki', format: 'pem' })), /not ed25519/)
})
