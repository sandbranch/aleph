import {
  BLOCK_VERSION,
  HANDLE_PURPOSE,
  handleClaimProblems,
  handleReleaseProblems,
  RELEASE_PURPOSE,
  tombstoneProblems,
  UNPUBLISH_PURPOSE,
  type DeviceRemoval,
  type DocumentCheck,
  type DocumentRefusal,
  type HandleClaimBody,
  type HandleReleaseBody,
  type PublicKeyHex,
  type PublishGrant,
  type SignedHandleClaim,
  type SignedHandleRelease,
  type SignedTombstone,
  type SignerProof,
  type TombstoneBody,
} from '@aleph/shared'
import { checkActsFor, checkAuthored, checkOwnKey, type AuthoredKind } from './acts-for.js'
import { stampOf } from './shapes.js'
import { signAs } from './statements.js'

// The instance's three signed documents (the N3 plan's section 4.2): a request to unpublish
// an address, a claim of a name on an instance, and a request to leave one. Each is checked
// by N2's `checkAuthored`, with a kind of its own, so the six steps of a block's check are
// written once for all of them. The first two take the rule a block's signer meets; leaving
// takes `checkOwnKey`, because it deletes everything the key published on the instance.

const TOMBSTONE: AuthoredKind = { member: 'tombstone', purpose: UNPUBLISH_PURPOSE, problems: tombstoneProblems, maySign: checkActsFor }
const CLAIM: AuthoredKind = { member: 'claim', purpose: HANDLE_PURPOSE, problems: handleClaimProblems, maySign: checkActsFor }
const RELEASE: AuthoredKind<DocumentRefusal> = { member: 'release', purpose: RELEASE_PURPOSE, problems: handleReleaseProblems, maySign: checkOwnKey }

/** The signed value with its grant beside it, when one is given. */
function withGrant<T extends object>(signed: T, grant: PublishGrant | undefined): T & { grant?: PublishGrant } {
  return grant === undefined ? signed : { ...signed, grant }
}

/**
 * What every maker does once it has signed: it throws an `Error` that lists the shape check's
 * problems, then checks the result as a reader would, with no removals, and throws when that
 * refuses, so a seed that doesn't match its proof, or a missing grant, is caught on the
 * author's side.
 */
function heldAsSigned(maker: string, what: string, signed: object, problems: (value: unknown) => string[], check: (value: unknown) => DocumentCheck): void {
  const found = problems(signed)
  if (found.length > 0) throw new Error(`${maker}: ${found.join('; ')}.`)
  const answer = check(signed)
  if (!answer.ok) throw new Error(`${maker}: a reader would refuse the signed ${what} (${answer.reason}).`)
}

const NO_REMOVALS = { removals: [] }

/**
 * A device's signature of a request to unpublish the address `author`/`id` from
 * `unpublishedAt` on, a time in Unix milliseconds cut down to the whole second. The grant goes
 * beside it when the signer's person is not `author`. Throws when the shape check or a reader
 * would refuse the result.
 */
export function signTombstone(
  input: { id: string; author: PublicKeyHex; unpublishedAt: number },
  deviceSeed: Uint8Array,
  signer: SignerProof,
  grant?: PublishGrant,
): SignedTombstone {
  const tombstone: TombstoneBody = { v: BLOCK_VERSION, id: input.id, author: input.author, unpublished_at: stampOf(input.unpublishedAt) }
  const signed: SignedTombstone = withGrant({ tombstone, sig: signAs(UNPUBLISH_PURPOSE, tombstone, deviceSeed), signer }, grant)
  heldAsSigned('signTombstone', 'request to unpublish', signed, tombstoneProblems, (value) => checkSignedTombstone(value, NO_REMOVALS))
  return signed
}

/**
 * Whether `value` is a request to unpublish that its `author` may make. The checks run in this
 * order, and the first that fails gives the answer:
 * 1. `value` is an object whose `tombstone` is an object with an integer `v` (`malformed`);
 * 2. `tombstone.v` is 1 (`unknown-version`);
 * 3. the shape check finds no problem and the body has a canonical form (`malformed`);
 * 4. `checkActsFor` passes for the purpose `unpublish`, with `known.removals`: the rule a
 *    block's signer meets, with the same reasons.
 * The fingerprint is the SHA-256 of the body's canonical JSON. Never throws.
 */
export function checkSignedTombstone(value: unknown, known: { removals: readonly DeviceRemoval[] }): DocumentCheck {
  return checkAuthored(value, TOMBSTONE, known.removals)
}

/**
 * A device's signature of a claim that `author` goes by `name` on the instance at `domain`,
 * from `claimedAt`, a time in Unix milliseconds cut down to the whole second. The grant goes
 * beside it when the signer's person is not `author`. Throws when the shape check or a reader
 * would refuse the result.
 */
export function signHandleClaim(
  input: { name: string; domain: string; author: PublicKeyHex; claimedAt: number },
  deviceSeed: Uint8Array,
  signer: SignerProof,
  grant?: PublishGrant,
): SignedHandleClaim {
  const claim: HandleClaimBody = { v: BLOCK_VERSION, name: input.name, domain: input.domain, author: input.author, claimed_at: stampOf(input.claimedAt) }
  const signed: SignedHandleClaim = withGrant({ claim, sig: signAs(HANDLE_PURPOSE, claim, deviceSeed), signer }, grant)
  heldAsSigned('signHandleClaim', 'claim of a name', signed, handleClaimProblems, (value) => checkSignedHandleClaim(value, NO_REMOVALS))
  return signed
}

/**
 * Whether `value` is a claim of a name that its `author` may make. The checks run in this
 * order, and the first that fails gives the answer:
 * 1. `value` is an object whose `claim` is an object with an integer `v` (`malformed`);
 * 2. `claim.v` is 1 (`unknown-version`);
 * 3. the shape check finds no problem, the name's and the domain's patterns among them, and
 *    the body has a canonical form (`malformed`);
 * 4. `checkActsFor` passes for the purpose `handle`, with `known.removals`: the rule a block's
 *    signer meets, with the same reasons.
 * Whether the name is free, and whether the domain is this instance's, are the instance's to
 * ask. The fingerprint is the SHA-256 of the body's canonical JSON. Never throws.
 */
export function checkSignedHandleClaim(value: unknown, known: { removals: readonly DeviceRemoval[] }): DocumentCheck {
  return checkAuthored(value, CLAIM, known.removals)
}

/**
 * A device's signature of a request that `author` leaves the instance at `domain` from
 * `releasedAt`, a time in Unix milliseconds cut down to the whole second, with `movedTo` the
 * domain it went to, left out when none is given. It carries no grant: only a device of
 * `author`'s own person may sign it. Throws when the shape check or a reader would refuse the
 * result.
 */
export function signHandleRelease(
  input: { domain: string; author: PublicKeyHex; releasedAt: number; movedTo?: string },
  deviceSeed: Uint8Array,
  signer: SignerProof,
): SignedHandleRelease {
  const release: HandleReleaseBody = {
    v: BLOCK_VERSION,
    domain: input.domain,
    author: input.author,
    released_at: stampOf(input.releasedAt),
    ...(input.movedTo === undefined ? {} : { moved_to: input.movedTo }),
  }
  const signed: SignedHandleRelease = { release, sig: signAs(RELEASE_PURPOSE, release, deviceSeed), signer }
  heldAsSigned('signHandleRelease', 'request to leave', signed, handleReleaseProblems, (value) => checkSignedHandleRelease(value, NO_REMOVALS))
  return signed
}

/**
 * Whether `value` is a request to leave that its `author` made. The checks run in this order,
 * and the first that fails gives the answer:
 * 1. `value` is an object whose `release` is an object with an integer `v` (`malformed`);
 * 2. `release.v` is 1 (`unknown-version`);
 * 3. the shape check finds no problem and the body has a canonical form (`malformed`);
 * 4. `checkOwnKey` passes for the purpose `handle-release`, with `known.removals`: N1's
 *    `checkSigned` and its four reasons, then `wrong-author` when the signer's person is not
 *    `release.author`. A grant beside it is never read.
 * The fingerprint is the SHA-256 of the body's canonical JSON. Never throws.
 */
export function checkSignedHandleRelease(value: unknown, known: { removals: readonly DeviceRemoval[] }): DocumentCheck {
  return checkAuthored(value, RELEASE, known.removals)
}
