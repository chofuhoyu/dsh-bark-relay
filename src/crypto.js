import {
  createHash, createPrivateKey,
  createPublicKey, generateKeyPairSync, randomBytes, randomInt, randomUUID, sign, timingSafeEqual, verify,
} from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export function b64url(buffer) {
  return Buffer.from(buffer).toString('base64url')
}

export { randomUUID }

export function fromB64url(value) {
  return Buffer.from(value, 'base64url')
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url')
}

export function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export function generateEnrollmentSecret() {
  return `dsh_relay_${randomBytes(24).toString('base64url')}`
}

export function generateBootstrapCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let value = ''
  for (let i = 0; i < 12; i += 1) value += alphabet[randomInt(alphabet.length)]
  return `${value.slice(0, 4)}-${value.slice(4, 8)}-${value.slice(8)}`
}

export function normalizeCode(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function generateInstanceKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: b64url(publicKey.export({ type: 'spki', format: 'der' })),
    privateKey: b64url(privateKey.export({ type: 'pkcs8', format: 'der' })),
  }
}

export function signInstanceChallenge(privateKeyText, challenge) {
  const key = createPrivateKey({ key: fromB64url(privateKeyText), type: 'pkcs8', format: 'der' })
  return b64url(sign(null, Buffer.from(challenge), key))
}

export function verifyInstanceChallenge(publicKeyText, challenge, signature) {
  try {
    const key = createPublicKey({ key: fromB64url(publicKeyText), type: 'spki', format: 'der' })
    return verify(null, Buffer.from(challenge), key, fromB64url(signature))
  } catch {
    return false
  }
}

export function ensureDataDir(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  try { chmodSync(dataDir, 0o700) } catch {}
}

export function ensureParent(file) {
  mkdirSync(dirname(file), { recursive: true })
}
