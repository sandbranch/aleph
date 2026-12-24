// The checks a document passes before anything here believes it
// (docs/plans/n1-identity.md, section 4.3). Every document of the synced
// folder arrives from a file that anyone with access to the folder can write,
// and `known.json` is checked for its shape alone when it is read, so each
// record, removal, holder statement and request goes through one of these on its way in, and
// again where it is used. A document that fails is ignored, never repaired:
// its signature covers every field but `sig`, so the object that verified is
// the object kept.

import {
  CLOCK_SKEW_MS,
  REQUEST_LIFE_MS,
  type DeviceHolder,
  type DevicePlatform,
  type DeviceRecord,
  type DeviceRemoval,
  type DeviceRequest,
  type PublicKeyHex,
  type Statement,
} from '@aleph/shared'
import { isPublicKey, requestWordOf, timeOf, verifyRequest, verifyStatement } from '@aleph/identity'

/** The longest label a record carries, in Unicode code points, as a request's. */
const NAME_LIMIT = 64
const PLATFORMS: ReadonlySet<unknown> = new Set<DevicePlatform>(['mac', 'windows', 'linux'])

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isPlatform = (value: unknown): value is DevicePlatform => PLATFORMS.has(value)

/**
 * Whether `value` is a statement of `purpose` about `device`, by `person` (any
 * person with null), whose signature verifies under its own issuer.
 */
function isStatementOf<P extends string>(value: unknown, purpose: P, person: PublicKeyHex | null, device: PublicKeyHex): value is Statement<P> {
  if (!isObject(value) || value.purpose !== purpose || value.subject !== device) return false
  return (person === null || value.issuer === person) && verifyStatement(value)
}

/**
 * The record of `device` that `value` holds, approved by `person` (any person
 * with null), or null. Its statement must verify and name that device. Its
 * name and platform are unsigned labels, held to the request's limits; its
 * seal is checked by the one computer that can, the one that asked.
 */
export function recordOf(value: unknown, person: PublicKeyHex | null, device: PublicKeyHex): DeviceRecord | null {
  if (!isObject(value) || value.v !== 1) return null
  const { statement, name, platform, seal } = value
  if (!isStatementOf(statement, 'device', person, device)) return null
  if (typeof name !== 'string' || Array.from(name).length > NAME_LIMIT || !isPlatform(platform)) return null
  if (seal !== null && typeof seal !== 'string') return null
  return { v: 1, statement, name, platform, seal }
}

/** The statement of `person` that `device` holds the person's key, from `value`, or null. */
export function holderOf(value: unknown, person: PublicKeyHex, device: PublicKeyHex): DeviceHolder | null {
  return isStatementOf(value, 'device-holder', person, device) ? value : null
}

/** The removal of `device` by `person` that `value` holds, or null. */
export function removalOf(value: unknown, person: PublicKeyHex, device: PublicKeyHex): DeviceRemoval | null {
  return isStatementOf(value, 'device-removal', person, device) ? value : null
}

function isRequestShape(value: unknown): value is DeviceRequest {
  if (!isObject(value) || value.v !== 1) return false
  const { device, name, platform, requested_at, proof, sig } = value
  return (
    typeof device === 'string' &&
    typeof name === 'string' &&
    isPlatform(platform) &&
    typeof requested_at === 'string' &&
    typeof proof === 'string' &&
    typeof sig === 'string'
  )
}

/** A request read from the folder: the document, and whether it is alive at the time it was read. */
export interface FoundRequest {
  request: DeviceRequest
  alive: boolean
}

/**
 * The request of `device` that `value` holds, or null: it names that device,
 * and its device signed it. Whether it is alive is told apart, by `aliveAt`,
 * so a request read once serves every later time. Its proof is checked apart,
 * once the person has typed the words (`proofHolds`).
 */
export function requestOf(value: unknown, device: PublicKeyHex): DeviceRequest | null {
  if (!isRequestShape(value) || value.device !== device) return null
  const made = timeOf(value.requested_at)
  // Checked at its own time, the request is alive by definition: what this checks is its shape and signature.
  return made !== null && verifyRequest(value, made) ? value : null
}

/**
 * The request filed under `word` that `value` holds, or null: its own device
 * signed it, and that device's word is `word` (docs/plans/n1-review2-fixes.md,
 * section 4.4). Any device whose word it is may file there, so the reader who
 * needs one device's request checks the device it names.
 */
export function requestNamed(value: unknown, word: string): DeviceRequest | null {
  if (!isRequestShape(value) || !isPublicKey(value.device) || requestWordOf(value.device) !== word) return null
  return requestOf(value, value.device)
}

/** Whether a request that passed `requestOf` is alive at `at` (ms): made at most 30 minutes before, and at most 5 minutes after. */
export function aliveAt(request: DeviceRequest, at: number): boolean {
  const made = timeOf(request.requested_at)
  return made !== null && made >= at - REQUEST_LIFE_MS && made <= at + CLOCK_SKEW_MS
}
