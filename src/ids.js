import { randomBytes } from 'node:crypto'

// Crockford Base32: no I, L, O or U, so tokens are unambiguous when read aloud
// or copied by hand. Every generated value is exactly 26 characters (128 bits
// of payload padded with two leading zero bits).
export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const SESSION_TOKEN_LENGTH = 26
export const SESSION_TOKEN_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/
const CONFUSABLES = { O: '0', I: '1', L: '1' }

function encodeCrockford(value, length = SESSION_TOKEN_LENGTH) {
  let remaining = BigInt(value)
  let encoded = ''
  for (let index = 0; index < length; index += 1) {
    encoded = CROCKFORD_ALPHABET[Number(remaining & 31n)] + encoded
    remaining >>= 5n
  }
  if (remaining !== 0n) throw new RangeError('value does not fit in the requested Crockford Base32 length')
  return encoded
}

/** Encode an unsigned byte string (at most 128 bits) as fixed-width Crockford Base32. */
export function bytesToCrockford(bytes, length = SESSION_TOKEN_LENGTH) {
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)
  return encodeCrockford(value, length)
}

/**
 * New session link token: 128 bits from the CSPRNG encoded as 26 canonical
 * uppercase Crockford Base32 characters (two leading padding bits).
 */
export function generateSessionToken() {
  return bytesToCrockford(randomBytes(16))
}

/**
 * Normalize a manually entered token. Comparison and lookup are case
 * insensitive; Crockford's O->0, I->1 and L->1 confusables are folded. Inputs
 * that still do not match the canonical 26-character alphabet are rejected by
 * isSessionToken instead of being silently repaired.
 */
export function normalizeSessionToken(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[OIL]/g, (character) => CONFUSABLES[character])
}

export function isSessionToken(value) {
  return SESSION_TOKEN_PATTERN.test(String(value ?? ''))
}

/**
 * New instance ID: a plain 26-character ULID (48-bit Unix millisecond
 * timestamp followed by 80 random bits), no prefix and no hyphens. Values
 * already stored in the database remain valid opaque IDs.
 */
export function generateInstanceId(now = Date.now()) {
  const milliseconds = Number(now)
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > 0xFFFFFFFFFFFF) {
    throw new RangeError('ULID timestamp must be a 48-bit Unix millisecond value')
  }
  const random = BigInt(`0x${randomBytes(10).toString('hex')}`)
  return encodeCrockford((BigInt(milliseconds) << 80n) | random)
}
