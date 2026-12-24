import { createHmac, pbkdf2, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import {
  CLOCK_SKEW_MS,
  REQUEST_LIFE_MS,
  type DevicePlatform,
  type DeviceRecord,
  type DeviceRequest,
  type DeviceStatement,
  type PublicKeyHex,
} from '@aleph/shared'
import { publicKeyOf, signBytes } from './keys.js'
import { bodyOf, isPublicKey, isRecord, PURPOSES, signingBytes, stampOf, timeOf, verifiesUnder } from './shapes.js'

// A second computer is approved by typing, on a computer that holds the person's key, the four
// words the new computer shows. Both sides make the same code key from the words and the new
// computer's public key: the request's `proof` shows the approver that the request was made
// with those words, and the record's `seal` shows the new computer that its approver typed them.

const derive = promisify(pbkdf2)
const ROUNDS = 600_000
const CODE_BYTES = 32
const SALT_PREFIX = 'aleph-approval-v1\n'
const HMAC_HEX = /^[0-9a-f]{64}$/
const PLATFORMS: ReadonlySet<unknown> = new Set<DevicePlatform>(['mac', 'windows', 'linux'])
/** The longest label a request carries, in Unicode code points. */
const NAME_LIMIT = 64

const REQUEST = PURPOSES.request
const PROOF = PURPOSES.proof
const SEAL = PURPOSES.seal

/**
 * The code key of four approval words for one device: PBKDF2-HMAC-SHA256 over the words in
 * lower case joined by single spaces, salted with `aleph-approval-v1`, a newline and the
 * device's public key in hex, at 600,000 rounds, 32 bytes. One derivation takes about 50 ms,
 * which is what makes a search of the 44 bits of four words cost years.
 */
export async function codeKey(words: readonly string[], device: PublicKeyHex): Promise<Uint8Array> {
  // The salt and the password are printed into strings, so a list or an object must not reach them.
  if (!isPublicKey(device)) throw new Error('A device key is 64 lowercase hex characters.')
  const typed: readonly unknown[] = words
  if (!typed.every((word) => typeof word === 'string')) throw new Error('Approval words are strings.')
  return derive(words.map((word) => word.toLowerCase()).join(' '), SALT_PREFIX + device, ROUNDS, CODE_BYTES, 'sha256')
}

function hmacOf(purpose: string, body: unknown, key: Uint8Array): string {
  return createHmac('sha256', key).update(signingBytes(purpose, body)).digest('hex')
}

/** Whether a written HMAC equals the expected one, compared in constant time. */
function sameHmac(written: unknown, expected: string): boolean {
  return typeof written === 'string' && HMAC_HEX.test(written) && timingSafeEqual(Buffer.from(written, 'hex'), Buffer.from(expected, 'hex'))
}

/** The label of a request: the device's name cut to 64 code points, so a long name never splits a character. */
function labelOf(name: string): string {
  return Array.from(name).slice(0, NAME_LIMIT).join('')
}

/**
 * A new computer's request for approval at time `at` (ms), signed with its own seed. Its
 * `proof` is the HMAC, under the code key of the words it shows, of the request without
 * `proof` and `sig`. A name longer than 64 code points is cut to 64.
 */
export function makeRequest(deviceSeed: Uint8Array, key: Uint8Array, label: { name: string; platform: DevicePlatform }, at: number): DeviceRequest {
  const name: unknown = label.name
  if (typeof name !== 'string' || !PLATFORMS.has(label.platform)) throw new Error('A request’s label is a name and a platform the format knows.')
  const unproved = { v: 1, device: publicKeyOf(deviceSeed), name: labelOf(label.name), platform: label.platform, requested_at: stampOf(at) } satisfies Omit<
    DeviceRequest,
    'proof' | 'sig'
  >
  const unsigned = { ...unproved, proof: hmacOf(PROOF, unproved, key) }
  return { ...unsigned, sig: signBytes(deviceSeed, signingBytes(REQUEST, unsigned)) }
}

function wellFormed(request: Record<string, unknown>): boolean {
  const { v, device, name, platform, proof } = request
  if (v !== 1 || !isPublicKey(device) || !PLATFORMS.has(platform)) return false
  return typeof name === 'string' && Array.from(name).length <= NAME_LIMIT && typeof proof === 'string' && HMAC_HEX.test(proof)
}

/**
 * Whether a request read from a file is well formed, signed by the device it names, and alive
 * at time `at` (ms): made no more than 30 minutes before `at`, and no more than 5 minutes after
 * it, which allows for a new computer whose clock runs ahead. Its proof is checked apart, by
 * `proofHolds`, once the person has typed the words. Never throws.
 */
export function verifyRequest(request: unknown, at: number): boolean {
  // A time that is not a number compares false with every bound, which would pass any request.
  const time: unknown = at
  if (typeof time !== 'number' || !Number.isFinite(time)) return false
  if (!isRecord(request) || !wellFormed(request)) return false
  const made = timeOf(request.requested_at)
  if (made === null || made < at - REQUEST_LIFE_MS || made > at + CLOCK_SKEW_MS) return false
  const device = request.device
  return isPublicKey(device) && verifiesUnder(device, REQUEST, bodyOf(request, 'sig'), request.sig)
}

/** Whether a request's `proof` was made with `key`, the code key of the words the person typed. Never throws. */
export function proofHolds(request: DeviceRequest, key: Uint8Array): boolean {
  try {
    return sameHmac(request.proof, hmacOf(PROOF, bodyOf(request, 'proof', 'sig'), key))
  } catch {
    // why: a request with no canonical form arrived from a file, and no proof can cover it.
    return false
  }
}

/** The seal an approver writes into a record: the HMAC, under the code key, of the whole statement, `sig` included. */
export function sealOf(statement: DeviceStatement, key: Uint8Array): string {
  return hmacOf(SEAL, statement, key)
}

/**
 * Whether a record's `seal` was made with `key` over the record's statement, which shows the
 * new computer that its approver typed its words. The statement's own signature and subject
 * are checked apart, with `verifyStatement`. A null seal never holds. Never throws.
 */
export function sealHolds(record: DeviceRecord, key: Uint8Array): boolean {
  try {
    return sameHmac(record.seal, sealOf(record.statement, key))
  } catch {
    // why: a record with no canonical form arrived from a file, and no seal can cover it.
    return false
  }
}
