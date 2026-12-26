import {
  BLOCK_VERSION,
  GRANT_PURPOSE,
  type ActsForCheck,
  type ActsForRefusal,
  type DeviceRemoval,
  type DigestHex,
  type PublicKeyHex,
  type SignatureHex,
  type SignerProof,
} from '@aleph/shared'
import { canonicalJson } from './canonical-json.js'
import { digestOf, isRecord } from './shapes.js'
import { checkSigned, verifyStatement } from './statements.js'

// The one rule for who may sign a document published under an author's key
// (docs/formats/signed-block.md): a device of the author's own person, or a device of a
// person who holds the author's publishing grant. A block, a profile card, a request to
// unpublish and a claim of a name ask it. A request to leave an instance asks the narrower
// rule beside it, `checkOwnKey`. Every one of them runs the same six steps around its rule,
// which `checkAuthored` holds once.

/** A device's signature of `body` for `purpose`, its proof, the grant beside it if any, and the key the document is published under. */
interface ActsForInput {
  purpose: string
  body: unknown
  sig: SignatureHex
  signer: SignerProof
  grant?: unknown
  author: PublicKeyHex
}

/** The grant's answer, beside a document whose signer's person is not its author. */
function grantRefusal(grant: unknown, author: unknown, person: PublicKeyHex): ActsForRefusal | null {
  if (grant === undefined) return 'no-grant'
  // `verifyStatement` comes first: it proves the grant's fields are what its issuer signed.
  if (!verifyStatement(grant) || !isRecord(grant)) return 'bad-grant'
  if (grant.purpose !== GRANT_PURPOSE || grant.issuer !== author || grant.subject !== person) return 'bad-grant'
  return null
}

/**
 * Whether `input.sig` speaks for `input.author`. The checks run in this order, and the first
 * that fails gives the answer:
 * 1. N1's `checkSigned` passes for `input.purpose` with `removals`, and its reason comes back
 *    as it is (`bad-statement`, `wrong-device`, `bad-signature`, `removed`);
 * 2. when the person who vouches for the device is `author`, the signature speaks for it, and
 *    a grant beside it is not read;
 * 3. otherwise a grant must be beside it (`no-grant`), and it must be a statement its issuer
 *    signed, of purpose `publish-grant`, issued by `author` to that person (`bad-grant`).
 * No date is compared: a removal refuses every signature of its device (N1's D9). `removals`
 * holds, for this signer, what the caller found by asking each carrier in reach for the
 * removal at the proof's issuer and device, with the removals it already knew (the plan's
 * D23); on the desktop it comes from `IdentityService.removalsFor(signer)`. The caller has
 * checked the document's shape and that its body has a canonical form. Never throws: an
 * `input` that is not an object answers `bad-statement`, as `checkSigned` does.
 */
export function checkActsFor(input: ActsForInput, removals: readonly DeviceRemoval[]): ActsForCheck {
  // Typed for the caller, read as unknown, because its parts arrive from anyone.
  const given: unknown = input
  if (!isRecord(given)) return { ok: false, reason: 'bad-statement' }
  const { purpose, body, sig, signer, grant, author } = given
  const signed = checkSigned({ purpose: purpose as string, body, sig: sig as SignatureHex, signer: signer as SignerProof }, removals)
  if (!signed.ok) return { ok: false, reason: signed.reason }
  if (signed.person !== author) {
    const refusal = grantRefusal(grant, author, signed.person)
    if (refusal !== null) return { ok: false, reason: refusal }
  }
  // `checkSigned` passed, so the proof is an object whose `device` is a key.
  return { ok: true, signer: signed.person, device: (signer as SignerProof).device }
}

/** The answer of `checkOwnKey`: `checkActsFor`'s, with `wrong-author` for a signer whose person is not the author. */
type OwnKeyCheck =
  | { ok: true; signer: PublicKeyHex; device: PublicKeyHex }
  | { ok: false; reason: 'bad-statement' | 'wrong-device' | 'bad-signature' | 'removed' | 'wrong-author' }

/**
 * Whether `input.sig` was made by a device of `input.author`'s own person, which is the one
 * rule a request to leave an instance meets, because leaving deletes everything the key
 * published there (the N3 plan's D18). Only a device of the author's own person may sign. A
 * grant beside the document is never read, so a member who holds the author's grant answers
 * `wrong-author` as a stranger does. `checkSigned`'s four reasons come back as they are, in
 * its order. Never throws: an `input` that is not an object answers `bad-statement`.
 */
export function checkOwnKey(input: ActsForInput, removals: readonly DeviceRemoval[]): OwnKeyCheck {
  // With no grant, `checkActsFor` answers `no-grant` for every signer who is not the author's own.
  const acts = checkActsFor({ ...input, grant: undefined }, removals)
  if (acts.ok) return acts
  return acts.reason === 'no-grant' || acts.reason === 'bad-grant' ? { ok: false, reason: 'wrong-author' } : { ok: false, reason: acts.reason }
}

/**
 * A document published under an author's key, as `checkAuthored` reads it: the member that
 * holds its body, its purpose, its shape check, and the rule of who may sign it, whose
 * refusals are `R`. A block, a card, a request to unpublish and a claim take `checkActsFor`,
 * and a request to leave takes `checkOwnKey`.
 */
export interface AuthoredKind<R extends string = ActsForRefusal> {
  member: string
  purpose: string
  problems: (value: unknown) => string[]
  maySign: (input: ActsForInput, removals: readonly DeviceRemoval[]) => { ok: true; signer: PublicKeyHex; device: PublicKeyHex } | { ok: false; reason: R }
}

/** The answer of `checkAuthored`, for every kind alike: a block's check, a card's and the instance's three documents'. */
type AuthoredCheck<R extends string = ActsForRefusal> =
  | { ok: true; author: PublicKeyHex; signer: PublicKeyHex; device: PublicKeyHex; fingerprint: DigestHex }
  | { ok: false; reason: 'malformed' | 'unknown-version' | R }

/**
 * The six steps of a document's check (the N2 plan's section 4.5), for the document `kind`
 * names; `checkSignedBlock` and `checkSignedProfile` give their order and their reasons. The
 * first three are the same for every kind: `malformed` when the value isn't an object whose
 * body is an object with an integer `v`, `unknown-version` when `v` isn't 1, and `malformed`
 * when the shape check finds a problem or the body has no canonical form. The last is
 * `kind.maySign`, asked with the document's purpose, body, signature, proof, grant and author:
 * `checkActsFor`, whose three steps make the six, or `checkOwnKey` for a request to leave. Its
 * refusal comes back as it is. The fingerprint is the SHA-256 of the body's canonical JSON.
 * Never throws.
 */
export function checkAuthored<R extends string>(value: unknown, kind: AuthoredKind<R>, removals: readonly DeviceRemoval[]): AuthoredCheck<R> {
  const body = isRecord(value) ? value[kind.member] : undefined
  if (!isRecord(value) || !isRecord(body) || !Number.isInteger(body.v)) return { ok: false, reason: 'malformed' }
  if (body.v !== BLOCK_VERSION) return { ok: false, reason: 'unknown-version' }
  if (kind.problems(value).length > 0) return { ok: false, reason: 'malformed' }
  let canonical: string
  try {
    canonical = canonicalJson(body)
  } catch {
    // why: a body with no canonical form (a lone surrogate, an undefined member, a hole) has no bytes to sign.
    return { ok: false, reason: 'malformed' }
  }
  // The shape check has held `sig`, `signer` and `author` to their forms; the rule reads them as unknown again.
  const author = body.author as PublicKeyHex
  const { sig, signer, grant } = value
  const acts = kind.maySign({ purpose: kind.purpose, body, sig: sig as SignatureHex, signer: signer as SignerProof, grant, author }, removals)
  if (!acts.ok) return { ok: false, reason: acts.reason }
  return { ok: true, author, signer: acts.signer, device: acts.device, fingerprint: digestOf(canonical) }
}
