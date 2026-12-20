import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey,
  createPublicKey, generateKeyPairSync, randomBytes, randomInt, randomUUID, sign, timingSafeEqual, verify,
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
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
  return `dshk_${randomBytes(24).toString('base64url')}`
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

export function generateTotpSecret() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bytes = randomBytes(20)
  let bits = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  let out = ''
  for (let i = 0; i + 5 <= bits.length; i += 5) out += alphabet[Number.parseInt(bits.slice(i, i + 5), 2)]
  return out
}

function base32Decode(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const char of secret.replace(/=+$/, '').toUpperCase()) {
    const index = alphabet.indexOf(char)
    if (index < 0) throw new Error('Invalid base32 secret')
    bits += index.toString(2).padStart(5, '0')
  }
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(Number.parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

export function totpCode(secret, time = Date.now(), step = 30, digits = 6) {
  const counter = Math.floor(time / 1000 / step)
  const buffer = Buffer.alloc(8)
  buffer.writeBigUInt64BE(BigInt(counter))
  const mac = createHmac('sha1', base32Decode(secret)).update(buffer).digest()
  const offset = mac[mac.length - 1] & 0x0f
  const binary = ((mac[offset] & 0x7f) << 24)
    | ((mac[offset + 1] & 0xff) << 16)
    | ((mac[offset + 2] & 0xff) << 8)
    | (mac[offset + 3] & 0xff)
  return String(binary % 10 ** digits).padStart(digits, '0')
}

export function verifyTotp(secret, token, time = Date.now()) {
  return verifyTotpCounter(secret, token, time) !== null
}

/** Return the matched TOTP counter (30s step), or null when the code is invalid. */
export function verifyTotpCounter(secret, token, time = Date.now()) {
  const normalized = String(token ?? '').replace(/\s+/g, '')
  if (!/^\d{6}$/.test(normalized)) return null
  const base = Math.floor(time / 1000 / 30)
  for (const offset of [-1, 0, 1]) {
    const counter = base + offset
    if (counter >= 0 && safeEqual(totpCode(secret, counter * 30_000), normalized)) return counter
  }
  return null
}

export function totpUri(secret, label = 'admin', issuer = 'DSH Relay') {
  return `otpauth://totp/${encodeURIComponent(`${issuer}:${label}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`
}

export function generateRecoveryCodes(count = 10) {
  const codes = []
  for (let i = 0; i < count; i += 1) {
    const raw = randomBytes(6).toString('hex').toUpperCase()
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`)
  }
  return codes
}

export function loadMasterKey(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const path = `${dataDir}/master.key`
  if (existsSync(path)) return Buffer.from(readFileSync(path, 'utf8').trim(), 'base64')
  const key = randomBytes(32)
  writeFileSync(path, key.toString('base64'), { mode: 0o600 })
  try { chmodSync(path, 0o600) } catch {}
  return key
}

export function encryptText(key, text) {
  if (text === null || text === undefined) return null
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}

export function decryptText(key, value) {
  if (!value) return null
  try {
    const raw = Buffer.from(value, 'base64')
    const iv = raw.subarray(0, 12)
    const tag = raw.subarray(12, 28)
    const encrypted = raw.subarray(28)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

export function ensureDataDir(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  try { chmodSync(dataDir, 0o700) } catch {}
}

export function ensureParent(file) {
  mkdirSync(dirname(file), { recursive: true })
}
