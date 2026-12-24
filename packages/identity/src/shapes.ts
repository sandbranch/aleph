import { SIGNING_PREFIX, type PublicKeyHex } from '@aleph/shared'
import { canonicalJson } from './canonical-json.js'
import { verifyBytes } from './keys.js'

// What every document of the format shares: the bytes a signature covers, the time stamps,
// and the shape checks a reader runs on a document that arrived from a file anyone can write.

/** The purposes of the format's own documents: the person's statements, the request, and the two HMACs. */
export const PURPOSES = {
  device: 'device',
  removal: 'device-removal',
  holder: 'device-holder',
  request: 'device-request',
  proof: 'device-request-proof',
  seal: 'device-approval-seal',
} as const

/**
 * The purposes reserved for the format's own documents. Each has its own maker and its own
 * check, so a device's signature of anything else never uses one: `signAs` refuses them and
 * `checkSigned` answers `bad-signature` for them. Otherwise a device could sign a body shaped
 * like a statement, and a reader that took the check's answer as the person's word would be fooled.
 */
export const RESERVED_PURPOSES: ReadonlySet<string> = new Set<string>(Object.values(PURPOSES))

const PUBLIC_HEX = /^[0-9a-f]{64}$/
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

/**
 * The bytes a signature or an HMAC of this format covers: the UTF-8 of `aleph-sig-v1`, a
 * newline, the purpose, a newline and the RFC 8785 canonical JSON of the body. The purpose
 * line keeps a signature made for one kind of document from passing as another. Throws when
 * the purpose is not a string of one line (a list or an object would print as one, and a
 * newline would move the body), and when the body has no canonical form (a lone surrogate,
 * a number that is not finite).
 */
export function signingBytes(purpose: string, body: unknown): Uint8Array {
  const line: unknown = purpose
  if (typeof line !== 'string' || line.includes('\n')) throw new Error('A purpose is a string of one line.')
  return new TextEncoder().encode(`${SIGNING_PREFIX}\n${line}\n${canonicalJson(body)}`)
}

/** Whether a signature of `body` for `purpose` verifies under `key`. Never throws. */
export function verifiesUnder(key: PublicKeyHex, purpose: string, body: unknown, sig: unknown): boolean {
  if (typeof sig !== 'string') return false
  try {
    return verifyBytes(key, signingBytes(purpose, body), sig)
  } catch {
    // why: a body with no canonical form arrived from a file, and no signature can cover it.
    return false
  }
}

/** A time in milliseconds since the epoch as the format writes it: ISO 8601 in UTC, whole seconds. */
export function stampOf(at: number): string {
  return new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

/** The time a stamp names, in milliseconds, or null when it is not a stamp of the format. */
export function timeOf(stamp: unknown): number | null {
  if (typeof stamp !== 'string' || !STAMP.test(stamp)) return null
  const time = Date.parse(stamp)
  // The round trip refuses a date that does not exist, such as the 30th of February.
  return Number.isNaN(time) || stampOf(time) !== stamp ? null : time
}

/** Whether a value is an ed25519 public key as the format writes one: 64 lowercase hex characters. */
export function isPublicKey(value: unknown): value is PublicKeyHex {
  return typeof value === 'string' && PUBLIC_HEX.test(value)
}

/** Whether a value is a JSON object (not null, not an array). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a value is a plain object, as JSON makes one: a record whose prototype is `Object`'s or none. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  const proto = Object.getPrototypeOf(value) as unknown
  return proto === Object.prototype || proto === null
}

/** A copy of a document without the fields named, which is the body a signature or HMAC covers. */
export function bodyOf(document: object, ...left: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(document).filter(([name]) => !left.includes(name)))
}
