import {
  BLOCK_PURPOSE,
  BLOCK_VERSION,
  publishedBlockProblems,
  signedBlockProblems,
  type BlockCheck,
  type DeviceRemoval,
  type DigestHex,
  type PublicKeyHex,
  type PublishedBlock,
  type PublishedProperty,
  type PublishedValue,
  type PublishGrant,
  type SignatureHex,
  type SignedBlock,
  type SignerProof,
  type TypedValue,
} from '@aleph/shared'
import { checkActsFor, checkAuthored, type AuthoredKind } from './acts-for.js'
import { canonicalJson } from './canonical-json.js'
import { digestOf, stampOf } from './shapes.js'
import { signAs } from './statements.js'

// The published block (docs/formats/signed-block.md): its body, its fingerprint, a
// device's signature of it, and the one check every app and instance runs on it.

/** A field's value as the workspace holds it: a query's `dateConstant` and a null `refBlockId` may come along, and neither travels. */
type ValueInput = Pick<TypedValue, 'type' | 'raw' | 'refBlockId'>

/** What `publishedBlock` is made from: a row's own parts, its three times in Unix milliseconds as `Block` holds them. */
interface PublishedBlockInput {
  id: string
  author: PublicKeyHex
  content: string
  kind?: string | null
  children?: readonly string[]
  properties?: ReadonlyArray<{ name: string; values: readonly ValueInput[] }>
  createdAt: number
  updatedAt: number
  publishedAt: number
}

function publishedValue({ type, raw, refBlockId }: ValueInput): PublishedValue {
  return typeof refBlockId === 'string' && refBlockId !== '' ? { type, raw, refBlockId } : { type, raw }
}

/**
 * A block's body as every app writes it, so that two apps publishing the same row make the
 * same bytes and one version has one fingerprint. A field that says nothing is left out:
 * an empty or null `kind`, an empty `children`, a property with no values, and `properties`
 * when none is left. Each time is cut down to the whole second. Throws an `Error` that lists
 * the shape check's problems when the result has any.
 */
export function publishedBlock(input: PublishedBlockInput): PublishedBlock {
  const properties: PublishedProperty[] = (input.properties ?? [])
    .filter((property) => property.values.length > 0)
    .map((property) => ({ name: property.name, values: property.values.map(publishedValue) }))
  const block: PublishedBlock = {
    v: BLOCK_VERSION,
    id: input.id,
    author: input.author,
    content: input.content,
    ...(input.kind == null || input.kind === '' ? {} : { kind: input.kind }),
    ...(input.children === undefined || input.children.length === 0 ? {} : { children: [...input.children] }),
    ...(properties.length === 0 ? {} : { properties }),
    created_at: stampOf(input.createdAt),
    updated_at: stampOf(input.updatedAt),
    published_at: stampOf(input.publishedAt),
  }
  const problems = publishedBlockProblems(block)
  if (problems.length > 0) throw new Error(`publishedBlock: ${problems.join('; ')}.`)
  return block
}

/**
 * A block's fingerprint: the SHA-256 of the UTF-8 bytes of its body's canonical JSON, with no
 * prefix, as 64 lowercase hex characters. It names one exact version and leaves out who signed.
 */
export function fingerprintOf(block: PublishedBlock): DigestHex {
  return digestOf(canonicalJson(block))
}

/**
 * A device's signature of `block`, with the device's proof and, when the signer's person is
 * not `block.author`, the author's grant. The result is checked as a reader would check it,
 * with no removals, and the function throws when the check refuses it, so a seed that
 * doesn't match its proof, or a missing grant, is caught on the author's side.
 */
export function signBlock(block: PublishedBlock, deviceSeed: Uint8Array, signer: SignerProof, grant?: PublishGrant): SignedBlock {
  const sig: SignatureHex = signAs(BLOCK_PURPOSE, block, deviceSeed)
  const signed: SignedBlock = grant === undefined ? { block, sig, signer } : { block, sig, signer, grant }
  const check = checkSignedBlock(signed, { removals: [] })
  if (!check.ok) throw new Error(`signBlock: a reader would refuse the signed block (${check.reason}).`)
  return signed
}

const BLOCK: AuthoredKind = { member: 'block', purpose: BLOCK_PURPOSE, problems: signedBlockProblems, maySign: checkActsFor }

/**
 * Whether `value` is a block its `author` published, and whose device signed it. The checks
 * run in this order, and the first that fails gives the answer:
 * 1. `value` is an object whose `block` is an object with an integer `v` (`malformed`);
 * 2. `block.v` is 1 (`unknown-version`);
 * 3. the shape check finds no problem and the body has a canonical form (`malformed`);
 * 4. N1's `checkSigned` passes for the purpose `block`, with `known.removals`, and its reason
 *    comes back as it is (`bad-statement`, `wrong-device`, `bad-signature`, `removed`);
 * 5. when the person who vouches for the device is `block.author`, the block passes, and a
 *    grant beside it is not read;
 * 6. otherwise a grant must be beside it (`no-grant`), and it must be a statement its issuer
 *    signed, of purpose `publish-grant`, issued by `block.author` to that person (`bad-grant`).
 * Steps 4 to 6 are `checkActsFor`'s, and the six are `checkAuthored`'s, which a profile card's
 * check runs too. No date is compared: a removal refuses every signature of its device (N1's
 * D9). On the desktop `known.removals` comes from `IdentityService.removalsFor(signer)`. A
 * reader shows only values of the body it verified. Never throws, because the value arrives
 * from anyone.
 */
export function checkSignedBlock(value: unknown, known: { removals: readonly DeviceRemoval[] }): BlockCheck {
  return checkAuthored(value, BLOCK, known.removals)
}
