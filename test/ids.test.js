import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CROCKFORD_ALPHABET, SESSION_TOKEN_LENGTH, bytesToCrockford, generateInstanceId,
  generateSessionToken, isSessionToken, normalizeSessionToken,
} from '../src/ids.js'
import { generateEnrollmentSecret } from '../src/crypto.js'
import { redactAccessPath } from '../src/access-log.js'

const CANONICAL = '0123456789ABCDEFGHJKMNPQRS'

function decodeCrockford(text) {
  let value = 0n
  for (const character of text) value = (value << 5n) | BigInt(CROCKFORD_ALPHABET.indexOf(character))
  return value
}

test('session tokens are 26 Crockford Base32 characters encoding 128 random bits', () => {
  assert.equal(SESSION_TOKEN_LENGTH, 26)
  assert.equal(CANONICAL.length, 26)
  assert.equal(CROCKFORD_ALPHABET, '0123456789ABCDEFGHJKMNPQRSTVWXYZ')
  assert.doesNotMatch(CROCKFORD_ALPHABET, /[ILOU]/)

  // Known 128-bit mappings: fixed width, leading zero padding and big-endian
  // bit order, with the top two bits of the 130-bit encoding always zero.
  assert.equal(bytesToCrockford(Buffer.alloc(16)), '0'.repeat(26))
  assert.equal(bytesToCrockford(Buffer.alloc(16, 0xff)), `7${'Z'.repeat(25)}`)
  const vector = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex')
  assert.equal(bytesToCrockford(vector), '00041061050R3GG28A1C60T3GF')
  assert.equal(decodeCrockford(bytesToCrockford(vector)), BigInt(`0x${vector.toString('hex')}`))

  const seen = new Set()
  const leading = new Set()
  for (let index = 0; index < 2000; index += 1) {
    const token = generateSessionToken()
    assert.equal(token.length, 26)
    assert.match(token, /^[0-9A-HJKMNP-TV-Z]{26}$/)
    assert.equal(isSessionToken(token), true)
    // 128 random bits only reach the low three bits of the first character.
    assert.match(token[0], /^[0-7]$/)
    leading.add(token[0])
    assert.ok(decodeCrockford(token) < (1n << 128n), 'token must stay inside 128 bits')
    seen.add(token)
  }
  assert.equal(seen.size, 2000, 'CSPRNG tokens must not repeat')
  assert.equal(leading.size, 8, 'every leading 3-bit value should be reachable')
})

test('manual token normalization folds case and Crockford confusables', () => {
  assert.equal(normalizeSessionToken(CANONICAL.toLowerCase()), CANONICAL)
  assert.equal(normalizeSessionToken(`  ${CANONICAL.toLowerCase()}  `), CANONICAL)
  assert.equal(normalizeSessionToken('o123456789abcdefghjkmnpqrs'), CANONICAL)
  assert.equal(normalizeSessionToken('0l23456789abcdefghjkmnpqrs'), CANONICAL)
  assert.equal(normalizeSessionToken(''), '')
  assert.equal(normalizeSessionToken(null), '')

  for (const malformed of [
    CANONICAL.slice(0, 25),
    `${CANONICAL}0`,
    CANONICAL.toLowerCase(),
    `${CANONICAL.slice(0, 25)}U`,
    `${CANONICAL.slice(0, 25)}I`,
    `${CANONICAL.slice(0, 25)}L`,
    `${CANONICAL.slice(0, 25)}O`,
    `${CANONICAL.slice(0, 13)}-${CANONICAL.slice(13)}`,
    `${CANONICAL.slice(0, 13)}_${CANONICAL.slice(13)}`,
    'not-a-token',
  ]) {
    assert.equal(isSessionToken(malformed), false, `${malformed} must not be canonical`)
  }
  assert.equal(isSessionToken(normalizeSessionToken('O'.repeat(26))), true, 'normalization runs before the alphabet check')
})

test('instance IDs are plain 26-character ULIDs with a millisecond timestamp prefix', () => {
  const now = 1700000000000
  const first = generateInstanceId(now)
  const second = generateInstanceId(now)
  assert.equal(first.length, 26)
  assert.match(first, /^[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.doesNotMatch(first, /inst_|-/)
  assert.match(first[0], /^[0-7]$/)
  assert.notEqual(first, second, 'the 80 random bits must differ per ID')
  assert.equal(Number(decodeCrockford(first) >> 80n), now, 'the first 48 bits are the Unix millisecond timestamp')
  const randomPart = decodeCrockford(first) & ((1n << 80n) - 1n)
  assert.ok(randomPart < (1n << 80n))
  assert.equal(Number(decodeCrockford(generateInstanceId(now + 1)) >> 80n), now + 1)
  assert.throws(() => generateInstanceId(-1), /ULID timestamp/)
  assert.throws(() => generateInstanceId(2 ** 48), /ULID timestamp/)
})

test('enrollment secrets use the dsh_relay_ prefix', () => {
  const secret = generateEnrollmentSecret()
  assert.match(secret, /^dsh_relay_[A-Za-z0-9_-]+$/)
  assert.doesNotMatch(secret, /^dshk_/)
  assert.notEqual(secret, generateEnrollmentSecret())
})

test('access logs redact session tokens from path segments and login redirects', () => {
  const token = CANONICAL
  assert.equal(redactAccessPath(`/s/${token}`), '/s/<redacted>')
  assert.equal(redactAccessPath(`/s/${token}/meta?x=1`), '/s/<redacted>/meta?x=1')
  assert.equal(redactAccessPath(`/s/${token}/ws`), '/s/<redacted>/ws')
  assert.equal(redactAccessPath(`/s/${token.toLowerCase()}`), '/s/<redacted>')
  assert.equal(redactAccessPath(`/relay/${token}`), '/relay/<redacted>')
  assert.equal(redactAccessPath(`/relay/${token}/meta`), '/relay/<redacted>/meta')
  for (const untouched of [
    '/', '/healthz', '/admin/api/overview', '/instances', '/relay', '/relay/', '/s/',
    '/relay/assets/session.js', '/relay/_api/enroll', '/relay/_plugin/ws',
  ]) {
    assert.equal(redactAccessPath(untouched), untouched)
  }
  const encodedNext = `/?next=${encodeURIComponent(`/s/${token}`)}`
  const redactedNext = redactAccessPath(encodedNext)
  assert.equal(redactedNext.includes(token), false)
  assert.equal(new URL(`http://relay.local${redactedNext}`).searchParams.get('next'), '/s/<redacted>')
  const rawNext = `/?next=/s/${token}&theme=dark`
  const redactedRawNext = redactAccessPath(rawNext)
  assert.equal(redactedRawNext.includes(token), false)
  assert.equal(new URL(`http://relay.local${redactedRawNext}`).searchParams.get('next'), '/s/<redacted>')
  assert.equal(new URL(`http://relay.local${redactedRawNext}`).searchParams.get('theme'), 'dark')
  assert.equal(redactAccessPath('/new?instance=test&workspace=ws'), '/new?instance=test&workspace=ws')
})
