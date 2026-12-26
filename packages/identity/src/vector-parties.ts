import { createHash } from 'node:crypto'
import type { DeviceRemoval, PublicKeyHex, SignerProof } from '@aleph/shared'
import { canonicalJson } from './canonical-json.js'
import { publicKeyOf } from './keys.js'
import { makeDeviceStatement, makeRemoval, signAs } from './statements.js'
import type { VectorAnswer, VectorParty } from './vector-check.js'

// The parties of the vectors and the helpers their cases are made with, shared by the builder
// of packages/shared/fixtures/signed-block-vectors.json and the builder of
// instance-vectors.json, so that both files sign with the same keys. It is exported from no
// index. Each seed is the SHA-256 of a fixed text, and every name and text is invented.

const SEED_TEXTS = {
  ana: 'aleph test person 1',
  'ana-desktop': 'aleph test device 1',
  'ana-laptop': 'aleph test device 2',
  bea: 'aleph test person 2',
  'bea-laptop': 'aleph test device 3',
  cai: 'aleph test person 3',
  'cai-laptop': 'aleph test device 4',
  bookshops: 'aleph test node 1',
} as const
export type PartyName = keyof typeof SEED_TEXTS

export const DESKTOP = 'ana-desktop'

export const at = (stamp: string): number => Date.parse(stamp)
export const VOUCHED = at('2026-12-01T09:00:00Z')
const REMOVED = at('2026-12-20T09:00:00Z')

const seedOfText = (text: string): Uint8Array => new Uint8Array(createHash('sha256').update(text, 'utf8').digest())
export const sha256 = (bytes: string): string => createHash('sha256').update(bytes, 'utf8').digest('hex')
export const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex')
/** A copy of a signature's text with its last character changed. */
export const broken = (hex: string): string => hex.slice(0, -1) + (hex.endsWith('0') ? '1' : '0')

export const seeds = Object.fromEntries(Object.entries(SEED_TEXTS).map(([name, text]) => [name, seedOfText(text)])) as Record<PartyName, Uint8Array>
export const keys = Object.fromEntries(Object.entries(seeds).map(([name, seed]) => [name, publicKeyOf(seed)])) as Record<PartyName, PublicKeyHex>

/** The proof that `device` signs as `person`, in a statement signed with `person`'s seed. */
export const proofOf = (person: PartyName, device: PartyName): SignerProof => ({
  device: keys[device],
  statement: makeDeviceStatement(seeds[person], keys[device], VOUCHED),
})
export const removalOf = (person: PartyName, device: PartyName): DeviceRemoval => makeRemoval(seeds[person], keys[device], REMOVED)

export const desktop = { seed: seeds[DESKTOP], proof: proofOf('ana', DESKTOP) }
export const laptop = { seed: seeds['ana-laptop'], proof: proofOf('ana', 'ana-laptop') }

/** A body signed as it stands, with N1's `signAs`, so that a check refuses it for its shape or its proof alone. */
export function asItStands(member: string, purpose: string, body: object, by = desktop): object {
  return { [member]: body, sig: signAs(purpose, body, by.seed), signer: by.proof }
}

/** What a case that passes answers about `body`, with the author and the signer the plan names. */
export function answerOf(body: object, author: PartyName, signer: PartyName): VectorAnswer {
  const canonical = canonicalJson(body)
  return { author: keys[author], signer: keys[signer], fingerprint: sha256(canonical), canonical_hex: hexOf(canonical) }
}

/** A case that passes, with what it answers. */
export const passed = (name: string, says: string, signed: object, answer: VectorAnswer, removals: DeviceRemoval[] = []) => ({
  name,
  says,
  signed,
  removals,
  expect: 'ok' as const,
  ...answer,
})
/** A case that is refused for `expect`. */
export const refused = <Refusal extends string>(name: string, says: string, signed: object, expect: Refusal, removals: DeviceRemoval[] = []) => ({
  name,
  says,
  signed,
  removals,
  expect,
})

/** Each party's seed text and public key, as both files hold them. */
export function parties(): Record<string, VectorParty> {
  return Object.fromEntries(Object.entries(SEED_TEXTS).map(([name, seed_text]) => [name, { seed_text, public: keys[name as PartyName] }]))
}
