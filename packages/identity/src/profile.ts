import {
  BLOCK_VERSION,
  PROFILE_PURPOSE,
  profileNameProblems,
  signedProfileProblems,
  type DeviceRemoval,
  type ProfileBody,
  type ProfileCheck,
  type PublicKeyHex,
  type PublishGrant,
  type SignatureHex,
  type SignedProfile,
  type SignerProof,
} from '@aleph/shared'
import { checkActsFor, checkAuthored, type AuthoredKind } from './acts-for.js'
import { canonicalJson } from './canonical-json.js'
import { digestOf, isPublicKey, stampOf, timeOf } from './shapes.js'
import { signAs } from './statements.js'

// The profile card (docs/formats/signed-block.md): the name people read beside an
// author's handle, signed by whoever may sign the author's blocks. The latest card wins.

/**
 * A card's body. The name is written in Unicode's NFC form, the time is cut down to the
 * whole second, and a card with no `name` says the author shows none. Throws an `Error` that
 * lists the name's problems when the shape check refuses it, and when `author` is not a key.
 */
export function makeProfile(input: { author: PublicKeyHex; name?: string; issuedAt: number }): ProfileBody {
  if (!isPublicKey(input.author)) throw new Error('makeProfile: author is not 64 lowercase hex characters.')
  const issued_at = stampOf(input.issuedAt)
  if (input.name === undefined) return { v: BLOCK_VERSION, author: input.author, issued_at }
  const name = input.name.normalize('NFC')
  const problems = profileNameProblems(name)
  if (problems.length > 0) throw new Error(`makeProfile: ${problems.join('; ')}.`)
  return { v: BLOCK_VERSION, author: input.author, name, issued_at }
}

/**
 * A device's signature of `profile`, with the device's proof and, when the signer's person is
 * not `profile.author`, the author's grant. The result is checked as a reader would check it,
 * with no removals, and the function throws when the check refuses it, so a seed that doesn't
 * match its proof, or a missing grant, is caught on the author's side.
 */
export function signProfile(profile: ProfileBody, deviceSeed: Uint8Array, signer: SignerProof, grant?: PublishGrant): SignedProfile {
  const sig: SignatureHex = signAs(PROFILE_PURPOSE, profile, deviceSeed)
  const signed: SignedProfile = grant === undefined ? { profile, sig, signer } : { profile, sig, signer, grant }
  const check = checkSignedProfile(signed, { removals: [] })
  if (!check.ok) throw new Error(`signProfile: a reader would refuse the signed card (${check.reason}).`)
  return signed
}

const PROFILE: AuthoredKind = { member: 'profile', purpose: PROFILE_PURPOSE, problems: signedProfileProblems, maySign: checkActsFor }

/**
 * Whether `value` is a card for its `author`, signed by a device that may speak for that key.
 * The checks run in this order, and the first that fails gives the answer:
 * 1. `value` is an object whose `profile` is an object with an integer `v` (`malformed`);
 * 2. `profile.v` is 1 (`unknown-version`);
 * 3. the shape check finds no problem, the name's rules among them, and the body has a
 *    canonical form (`malformed`);
 * 4. `checkActsFor` passes for the purpose `profile`, with `known.removals`: the same rule a
 *    block's signer meets, with the same reasons.
 * The fingerprint is the SHA-256 of the body's canonical JSON, as a block's is. On the desktop
 * `known.removals` comes from `IdentityService.removalsFor(signer)`. Never throws, because the
 * value arrives from anyone.
 */
export function checkSignedProfile(value: unknown, known: { removals: readonly DeviceRemoval[] }): ProfileCheck {
  return checkAuthored(value, PROFILE, known.removals)
}

/**
 * Of two cards that passed `checkSignedProfile` for one author, the one every reader shows:
 * the later `issued_at`, and for two of the same second the one whose fingerprint is higher.
 * The answer is the same whichever order the two are given in. Two cards with one body name
 * the same thing, and the first is answered.
 */
export function laterProfile(a: SignedProfile, b: SignedProfile): SignedProfile {
  const [timeA, timeB] = [timeOf(a.profile.issued_at) ?? 0, timeOf(b.profile.issued_at) ?? 0]
  if (timeA !== timeB) return timeA > timeB ? a : b
  // Lowercase hex of one length orders as the numbers it writes.
  return digestOf(canonicalJson(b.profile)) > digestOf(canonicalJson(a.profile)) ? b : a
}
