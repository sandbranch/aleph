import { createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto'
import type { PublicKeyHex, SignatureHex } from '@aleph/shared'

/** An ed25519 private key is made from a seed of 32 bytes. */
export const SEED_BYTES = 32

const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const PUBLIC_HEX = /^[0-9a-f]{64}$/
const SIGNATURE_HEX = /^[0-9a-f]{128}$/

/**
 * The private key of a seed. The DER text it is made from holds a copy of the seed, which is
 * zeroed once the key is made. The key object keeps its own copy inside OpenSSL, out of reach.
 */
function privateKeyOf(seed: Uint8Array): KeyObject {
  const given: unknown = seed
  if (!(given instanceof Uint8Array) || given.length !== SEED_BYTES) throw new Error(`A seed is ${SEED_BYTES} bytes.`)
  const der = Buffer.concat([PKCS8_PREFIX, given])
  try {
    return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
  } finally {
    der.fill(0)
  }
}

/** A new seed: 32 random bytes from the system's generator. */
export function newSeed(): Uint8Array {
  return new Uint8Array(randomBytes(SEED_BYTES))
}

/** The public key of a seed, as 64 lowercase hex characters. */
export function publicKeyOf(seed: Uint8Array): PublicKeyHex {
  const spki = createPublicKey(privateKeyOf(seed)).export({ format: 'der', type: 'spki' })
  return spki.subarray(SPKI_PREFIX.length).toString('hex')
}

/** The ed25519 signature of `bytes` by a seed's key, as 128 lowercase hex characters. */
export function signBytes(seed: Uint8Array, bytes: Uint8Array): SignatureHex {
  return sign(null, bytes, privateKeyOf(seed)).toString('hex')
}

/**
 * Whether `sig` is a signature of `bytes` under `publicKey`. A malformed key or signature, or
 * a value of another type, answers false and never throws, because both arrive from files
 * that anyone can write.
 */
export function verifyBytes(publicKey: PublicKeyHex, bytes: Uint8Array, sig: SignatureHex): boolean {
  const [hex, message, signature]: unknown[] = [publicKey, bytes, sig]
  // A regular expression's test prints its argument first, so a list of one hex text would pass it: the types come first.
  if (typeof hex !== 'string' || typeof signature !== 'string' || !(message instanceof Uint8Array)) return false
  if (!PUBLIC_HEX.test(hex) || !SIGNATURE_HEX.test(signature)) return false
  const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' })
  return verify(null, message, key, Buffer.from(signature, 'hex'))
}
