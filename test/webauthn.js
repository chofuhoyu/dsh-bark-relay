import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'

function sha256(value) {
  return createHash('sha256').update(value).digest()
}

function uint32(value) {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value >>> 0)
  return buffer
}

/**
 * A minimal software WebAuthn authenticator for tests. It produces the
 * attestation/assertion JSON a browser would send to the relay's endpoints.
 */
export class VirtualAuthenticator {
  constructor({ rpID, origin }) {
    this.rpID = rpID
    this.origin = origin
    this.counter = 0
    this.credentialId = randomBytes(24).toString('base64url')
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    this.privateKey = keys.privateKey
    this.publicKey = keys.publicKey
  }

  clientData(type, challenge) {
    const payload = JSON.stringify({
      type, challenge, origin: this.origin, crossOrigin: false,
    })
    return Buffer.from(payload, 'utf8')
  }

  authenticatorData(flags, extra = Buffer.alloc(0)) {
    return Buffer.concat([
      sha256(Buffer.from(this.rpID, 'utf8')), Buffer.from([flags]), uint32(this.counter), extra,
    ])
  }

  cosePublicKey() {
    const jwk = this.publicKey.export({ format: 'jwk' })
    return Buffer.from(isoCBOR.encode(new Map([
      [1, 2], [3, -7], [-1, 1],
      [-2, isoBase64URL.toBuffer(jwk.x)],
      [-3, isoBase64URL.toBuffer(jwk.y)],
    ])))
  }

  async create(options) {
    const clientDataJSON = this.clientData('webauthn.create', options.challenge)
    const id = isoBase64URL.toBuffer(this.credentialId)
    const attestedCredentialData = Buffer.concat([
      Buffer.alloc(16), Buffer.from([(id.length >> 8) & 0xff, id.length & 0xff]), id, this.cosePublicKey(),
    ])
    const authData = this.authenticatorData(0x45, attestedCredentialData)
    const attestationObject = Buffer.from(isoCBOR.encode(new Map([
      ['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)],
    ])))
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: isoBase64URL.fromBuffer(clientDataJSON),
        attestationObject: isoBase64URL.fromBuffer(attestationObject),
        transports: ['internal'],
      },
    }
  }

  async get(options) {
    this.counter += 1
    const clientDataJSON = this.clientData('webauthn.get', options.challenge)
    const authData = this.authenticatorData(0x05)
    const signature = sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), this.privateKey)
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: isoBase64URL.fromBuffer(clientDataJSON),
        authenticatorData: isoBase64URL.fromBuffer(authData),
        signature: isoBase64URL.fromBuffer(signature),
      },
    }
  }
}
