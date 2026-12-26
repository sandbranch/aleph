import { createHash } from 'node:crypto'
import { GRANT_PURPOSE, SIGNING_PREFIX, type DigestHex, type PublicKeyHex } from '@aleph/shared'
import { canonicalJson } from './canonical-json.js'
import { verifyBytes } from './keys.js'

// What every document of the format shares: the bytes a signature covers, the digest, the
// time stamps, and the shape checks a reader runs on a document that arrived from a file
// anyone can write.

/** The purposes of what no device's signature is: the person's statements, the publishing grant, the request, and the two HMACs. */
export const PURPOSES = {
  device: 'device',
  removal: 'device-removal',
  holder: 'device-holder',
  grant: GRANT_PURPOSE,
  request: 'device-request',
  proof: 'device-request-proof',
  seal: 'device-approval-seal',
} as const

/**
 * The purposes reserved for those. Each has its own maker and its own check, so a device never
 * signs under one: `signAs` refuses them and `checkSigned` answers `bad-signature` for them.
 * Otherwise a device could sign a body shaped like a statement, and a reader that took the
 * check's answer as the person's word would be fooled. A block's purpose and a change's are not
 * reserved, and neither are the instance's three (`unpublish`, `handle`, `handle-release`),
 * because a device is what signs those, with `signAs`, and `checkSigned` reads them.
 */
export const RESERVED_PURPOSES: ReadonlySet<string> = new Set<string>(Object.values(PURPOSES))

const PUBLIC_HEX = /^[0-9a-f]{64}$/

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

/** The SHA-256 of a text's UTF-8 bytes, or of the bytes given, as 64 lowercase hex characters. */
export function digestOf(data: string | Uint8Array): DigestHex {
  return createHash('sha256').update(data).digest('hex')
}

// The time stamp's rule has its one home in `@aleph/shared`, which the published format's
// shape check reads too; the package's own documents take it from here.
export { stampOf, timeOf } from '@aleph/shared'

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
