import {
  GRANT_PURPOSE,
  type DeviceHolder,
  type DeviceRemoval,
  type DeviceStatement,
  type PublicKeyHex,
  type PublishGrant,
  type SignatureHex,
  type SignerCheck,
  type SignerProof,
  type Statement,
} from '@aleph/shared'
import { publicKeyOf, signBytes } from './keys.js'
import { bodyOf, isPlainRecord, isPublicKey, isRecord, PURPOSES, RESERVED_PURPOSES, signingBytes, stampOf, timeOf, verifiesUnder } from './shapes.js'

/** What a device signed, as a reader meets it: the purpose and body it signed, its signature, and its proof. */
export interface DeviceSigned {
  purpose: string
  body: unknown
  sig: SignatureHex
  signer: SignerProof
}

function makeStatement<P extends string>(purpose: P, personSeed: Uint8Array, device: PublicKeyHex, at: number): Statement<P> {
  if (!isPublicKey(device)) throw new Error('A device key is 64 lowercase hex characters.')
  const body = { v: 1, purpose, issuer: publicKeyOf(personSeed), subject: device, issued_at: stampOf(at) } satisfies Omit<Statement<P>, 'sig'>
  return { ...body, sig: signBytes(personSeed, signingBytes(purpose, body)) }
}

/** The person's statement that `device` is one of their computers, signed with the person's seed at time `at` (ms). */
export function makeDeviceStatement(personSeed: Uint8Array, device: PublicKeyHex, at: number): DeviceStatement {
  return makeStatement(PURPOSES.device, personSeed, device, at)
}

/** The person's removal of `device`, signed with the person's seed. It is permanent for that device key. */
export function makeRemoval(personSeed: Uint8Array, device: PublicKeyHex, at: number): DeviceRemoval {
  return makeStatement(PURPOSES.removal, personSeed, device, at)
}

/**
 * The statement in which the key a block is published under (`authorSeed`'s) lets `person`
 * publish under it, signed at time `at` (ms). It names no node, so it covers everything
 * published under that key. N2 makes no removal of a grant: phase 4 adds one.
 */
export function makePublishGrant(authorSeed: Uint8Array, person: PublicKeyHex, at: number): PublishGrant {
  // The shared maker's message names a device, which a grant's subject is not.
  if (!isPublicKey(person)) throw new Error('A person key is 64 lowercase hex characters.')
  return makeStatement(GRANT_PURPOSE, authorSeed, person, at)
}

/**
 * The statement a value holds when its shape is a statement's and its signature verifies
 * under its own `issuer` for its own `purpose`, or null. The body the signature covers is
 * every field but `sig`, so a field added later is covered with no new rule.
 */
function heldStatement(value: unknown): Statement<string> | null {
  if (!isRecord(value)) return null
  const { v, purpose, issuer, subject, issued_at, sig } = value
  if (v !== 1 || typeof purpose !== 'string' || !isPublicKey(issuer) || !isPublicKey(subject)) return null
  if (timeOf(issued_at) === null || typeof sig !== 'string') return null
  if (!verifiesUnder(issuer, purpose, bodyOf(value, 'sig'), sig)) return null
  return { v, purpose, issuer, subject, issued_at: String(issued_at), sig }
}

/**
 * Whether a statement of any of the person's purposes is well formed and signed by its `issuer`. Never
 * throws, because statements arrive from files that anyone can write. It says nothing of
 * the purpose: a caller that needs a `device` statement checks the purpose too.
 */
export function verifyStatement(statement: unknown): boolean {
  return heldStatement(statement) !== null
}

/**
 * A device's signature of `body` for `purpose`, which `checkSigned` checks against its proof.
 * Throws for a reserved purpose of the format (`RESERVED_PURPOSES`): a device never signs
 * under one, and each of those documents has its own maker.
 */
export function signAs(purpose: string, body: unknown, deviceSeed: Uint8Array): SignatureHex {
  // A purpose that is not a string is refused by `signingBytes`, after this lookup by identity.
  if (RESERVED_PURPOSES.has(purpose)) throw new Error(`A device never signs under the format's own purpose "${purpose}".`)
  return signBytes(deviceSeed, signingBytes(purpose, body))
}

/** The person's statement that `device` holds the person's key, signed with the person's seed. A removal of the device ends it. */
export function makeHolder(personSeed: Uint8Array, device: PublicKeyHex, at: number): DeviceHolder {
  return makeStatement(PURPOSES.holder, personSeed, device, at)
}

/** Whether `value` is a valid removal, by `issuer`, of `device`. A removal whose signature fails counts for nothing. */
function removes(value: unknown, issuer: PublicKeyHex, device: PublicKeyHex): boolean {
  // The cheap comparisons first, so a long list costs one signature check per match alone.
  if (!isRecord(value) || value.purpose !== PURPOSES.removal || value.issuer !== issuer || value.subject !== device) return false
  return heldStatement(value) !== null
}

/**
 * Whose signature `signed.sig` is, or why it belongs to no one. The checks run in this order,
 * and the first that fails gives the reason:
 * 1. `signer.statement` is a statement signed by its `issuer`, of purpose `device` (`bad-statement`);
 * 2. the statement's `subject` is `signer.device` (`wrong-device`);
 * 3. `signed.purpose` is not a reserved one (`RESERVED_PURPOSES`), and `sig` verifies
 *    under `signer.device` for `signed.purpose` and `signed.body` (`bad-signature`);
 * 4. no removal in `removals` of purpose `device-removal`, by that issuer, of that device, has a
 *    signature that verifies (`removed`).
 * No date is compared anywhere: a removed computer can claim any time in what it signs, so a
 * removal refuses every signature of its device, whenever the signature says it was made.
 * Never throws: every part may come from a file that anyone can write. A `signed` that is not
 * a plain object answers `bad-statement`, a `purpose` that is not a string `bad-signature`, and
 * a `removals` that is not a list `removed`, since it can't show that no removal is known.
 */
export function checkSigned(signed: DeviceSigned, removals: readonly DeviceRemoval[]): SignerCheck {
  // Typed for the caller, read as unknown: each field is read once, then checked by its type.
  const given: unknown = signed
  const list: unknown = removals
  if (!isPlainRecord(given)) return { ok: false, reason: 'bad-statement' }
  const { purpose, body, sig, signer: proof } = given
  const statement = heldStatement(isRecord(proof) ? proof.statement : undefined)
  if (statement?.purpose !== PURPOSES.device) return { ok: false, reason: 'bad-statement' }
  const device = isRecord(proof) ? proof.device : undefined
  if (!isPublicKey(device) || statement.subject !== device) return { ok: false, reason: 'wrong-device' }
  // No device signature is valid under a reserved purpose, so none is checked.
  // The type comes first: a set's lookup compares by identity, so a list holding a reserved purpose would pass it.
  if (typeof purpose !== 'string' || RESERVED_PURPOSES.has(purpose) || !verifiesUnder(device, purpose, body, sig)) {
    return { ok: false, reason: 'bad-signature' }
  }
  if (!isList(list) || list.some((removal) => removes(removal, statement.issuer, device))) return { ok: false, reason: 'removed' }
  return { ok: true, person: statement.issuer }
}

const isList = (value: unknown): value is readonly unknown[] => Array.isArray(value)
