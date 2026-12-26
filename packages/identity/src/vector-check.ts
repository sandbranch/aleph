import {
  BLOCK_PURPOSE,
  type BlockRefusal,
  type ChangeRefusal,
  type DeviceRemoval,
  type DigestHex,
  type ProfileRefusal,
  type PublicKeyHex,
  type SignedProfile,
} from '@aleph/shared'
import { canonicalJson } from './canonical-json.js'
import { checkSignedChange } from './change.js'
import { publicKeyOf } from './keys.js'
import { checkSignedProfile, laterProfile } from './profile.js'
import { digestOf, isRecord, signingBytes } from './shapes.js'
import { checkSignedBlock } from './signed-block.js'

// The vectors of the published format (packages/shared/fixtures/signed-block-vectors.json):
// their shape, and the runner that holds an implementation to them. The desktop's and the
// instance's tests both call `vectorProblems` on the one file, and a second implementation
// reads the same members. Every name and text in the file is invented.

/** A party of the vectors: the text whose SHA-256 is its seed, and the public key of that seed. */
export interface VectorParty {
  seed_text: string
  public: PublicKeyHex
}

/**
 * One case of the canonical form (RFC 8785), by what `check` asks of it: the input's canonical
 * text has these bytes, lists its values in this order, prints each number as its text, or the
 * input is refused.
 */
export type CanonicalVector = { name: string; says: string } & (
  | { check: 'bytes'; input_text: string; expect_hex: string }
  | { check: 'order'; input_text: string; expect_values: string[] }
  | { check: 'numbers'; numbers: Array<{ ieee_hex: string; text: string }> }
  | { check: 'refused'; input_text: string }
)

/** What a case that passes must answer, and the canonical bytes of the body its fingerprint covers. */
export interface VectorAnswer {
  author?: PublicKeyHex
  signer?: PublicKeyHex
  fingerprint?: DigestHex
  canonical_hex?: string
}

/** One case of a signed document (a block, a profile card, or one of the instance's three): the document as a value or as its JSON text, what the reader knows, and the verdict. */
export interface SignedVector<Refusal> extends VectorAnswer {
  name: string
  says: string
  signed?: object
  text?: string
  removals: DeviceRemoval[]
  expect: 'ok' | Refusal
}

export type BlockVector = SignedVector<BlockRefusal>

/**
 * A profile case. With `other` it holds two cards that both pass, and `author`, `signer`,
 * `fingerprint` and `canonical_hex` describe the one every reader keeps of the two.
 */
export type ProfileVector = SignedVector<ProfileRefusal> & { other?: object }

/** One case of a change's envelope, with the bytes it is offered with. A case that passes names its author. */
export interface ChangeVector {
  name: string
  says: string
  signed: object
  update_hex: string
  removals: DeviceRemoval[]
  expect: 'ok' | ChangeRefusal
  author?: PublicKeyHex
}

/** The whole file (the plan's section 4.9, with the profile cases of 4.10). */
export interface SignedBlockVectors {
  v: 1
  parties: Record<string, VectorParty>
  canonical: CanonicalVector[]
  /** The exact bytes the signature of one block case covers. */
  signing: { case: string; signing_hex: string }
  blocks: BlockVector[]
  changes: ChangeVector[]
  profiles: ProfileVector[]
}

type Obj = Record<string, unknown>
interface Known {
  removals: readonly DeviceRemoval[]
}
/** The part of a check's answer the runner reads: the reason, or what a passing answer names. */
type Answer = { ok: false; reason: string } | { ok: true; author: PublicKeyHex; signer: PublicKeyHex; fingerprint: DigestHex }

const HEX = /^(?:[0-9a-f]{2})*$/
const DOUBLE_HEX = /^[0-9a-f]{16}$/

const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex')
const fingerprintOfBody = (body: unknown): DigestHex => digestOf(canonicalJson(body))
const verdictOf = (answer: { ok: boolean; reason?: string }): string => (answer.ok ? 'ok' : String(answer.reason))

/** `what` when the code's answer isn't the one the case holds. */
export function differs(what: string, held: unknown, worked: string): string | null {
  return held === worked ? null : `${what} is ${JSON.stringify(held)}, and the code works out ${JSON.stringify(worked)}`
}

/** The canonical text of a case's JSON input, or null when it has no canonical form. */
function canonicalOf(text: string): string | null {
  try {
    return canonicalJson(JSON.parse(text))
  } catch {
    // why: a `refused` case is exactly this, and every other case reports it as its problem.
    return null
  }
}

function numberProblem(numbers: unknown): string | null {
  if (!Array.isArray(numbers) || numbers.length === 0) return 'holds no number'
  for (const pair of numbers as unknown[]) {
    if (!isRecord(pair) || typeof pair.ieee_hex !== 'string' || !DOUBLE_HEX.test(pair.ieee_hex)) return 'holds a number that is not 8 bytes of hex'
    const printed = canonicalJson(Buffer.from(pair.ieee_hex, 'hex').readDoubleBE(0))
    if (printed !== pair.text) return `${pair.ieee_hex} prints as ${printed}, and the case says ${JSON.stringify(pair.text)}`
  }
  return null
}

/** The values of a flat object of strings in the order its canonical text writes them, which a parsed object would not keep for a name such as "1". */
function valuesInOrder(canonical: string): string[] {
  return [...canonical.matchAll(/:("(?:[^"\\]|\\.)*")/g)].map((found) => JSON.parse(found[1] ?? '""') as string)
}

function canonicalProblem(vector: Obj): string | null {
  if (vector.check === 'numbers') return numberProblem(vector.numbers)
  if (typeof vector.input_text !== 'string') return 'holds no input_text'
  const canonical = canonicalOf(vector.input_text)
  if (vector.check === 'refused') return canonical === null ? null : `is written as ${canonical}, and the case says it is refused`
  if (canonical === null) return 'has no canonical form'
  if (vector.check === 'bytes') return differs('expect_hex', vector.expect_hex, hexOf(canonical))
  if (vector.check !== 'order') return `asks an unknown check, ${JSON.stringify(vector.check)}`
  return differs('expect_values', JSON.stringify(vector.expect_values), JSON.stringify(valuesInOrder(canonical)))
}

/** The document a case holds, parsed when it is held as text. A case holds one of the two, so that neither a missing document nor a spare one passes. */
function documentOf(vector: Obj): { value: unknown } | { problem: string } {
  const { signed, text } = vector
  if ((signed === undefined) === (text === undefined)) return { problem: 'holds neither or both of `signed` and `text`' }
  if (text === undefined) return { value: signed }
  if (typeof text !== 'string') return { problem: 'holds a `text` that is not a string' }
  try {
    return { value: JSON.parse(text) as unknown }
  } catch {
    // why: the check can't be asked about a text no JSON parser reads, so the case itself is wrong.
    return { problem: 'holds a `text` that is not JSON' }
  }
}

/** For a case that passed: its author, signer, canonical bytes and fingerprint, and that the bytes' SHA-256 is that fingerprint. */
function answerProblem(vector: Obj, answer: Extract<Answer, { ok: true }>, body: unknown): string | null {
  return (
    differs('author', vector.author, answer.author) ??
    differs('signer', vector.signer, answer.signer) ??
    differs('canonical_hex', vector.canonical_hex, hexOf(canonicalJson(body))) ??
    differs('fingerprint', vector.fingerprint, answer.fingerprint) ??
    differs('the SHA-256 of canonical_hex', digestOf(Buffer.from(String(vector.canonical_hex), 'hex')), answer.fingerprint)
  )
}

/** One case of a signed document: the verdict of `check`, then, when it passes, what it answers about the body under `member`. */
export function signedProblem(vector: Obj, member: string, check: (value: unknown, known: Known) => Answer): string | null {
  const held = documentOf(vector)
  if ('problem' in held) return held.problem
  if (!Array.isArray(vector.removals)) return 'holds no list of removals'
  const answer = check(held.value, { removals: vector.removals as DeviceRemoval[] })
  if (verdictOf(answer) !== vector.expect) return `expects ${JSON.stringify(vector.expect)}, and the check answers "${verdictOf(answer)}"`
  if (!answer.ok) return null
  // A check that passed read an object with that member.
  return answerProblem(vector, answer, (held.value as Obj)[member])
}

/** Two cards of one author: both pass, and whichever is given first, the one the case describes is kept. */
function pairProblem(vector: Obj): string | null {
  if (vector.expect !== 'ok') return 'holds two cards, which only a case that expects "ok" does'
  const known = { removals: vector.removals as DeviceRemoval[] }
  const cards = [vector.signed, vector.other] as SignedProfile[]
  const answers = cards.map((card) => checkSignedProfile(card, known))
  const refused = answers.find((answer) => verdictOf(answer) !== vector.expect)
  if (refused !== undefined || !Array.isArray(vector.removals)) return `expects ${JSON.stringify(vector.expect)} for both cards`
  const [first, second] = cards as [SignedProfile, SignedProfile]
  for (const kept of [laterProfile(first, second), laterProfile(second, first)]) {
    if (fingerprintOfBody(kept.profile) !== vector.fingerprint) return 'keeps the other card of the two'
  }
  const at = answers.findIndex((answer) => answer.ok && answer.fingerprint === vector.fingerprint)
  const [answer, card] = [answers[at], cards[at]]
  return answer?.ok === true && card !== undefined ? answerProblem(vector, answer, card.profile) : 'describes neither card'
}

function profileProblem(vector: Obj): string | null {
  return vector.other === undefined ? signedProblem(vector, 'profile', checkSignedProfile) : pairProblem(vector)
}

function changeProblem(vector: Obj): string | null {
  const { update_hex: hex, removals } = vector
  if (typeof hex !== 'string' || !HEX.test(hex)) return 'holds an update_hex that is not hex'
  if (!Array.isArray(removals)) return 'holds no list of removals'
  const answer = checkSignedChange(vector.signed, new Uint8Array(Buffer.from(hex, 'hex')), { removals: removals as DeviceRemoval[] })
  if (verdictOf(answer) !== vector.expect) return `expects ${JSON.stringify(vector.expect)}, and the check answers "${verdictOf(answer)}"`
  return answer.ok ? differs('author', vector.author, answer.author) : null
}

/** A party whose public key is not the one its seed text gives. */
function partyProblem(party: unknown): string | null {
  if (!isRecord(party) || typeof party.seed_text !== 'string') return 'holds no seed_text'
  const seed = new Uint8Array(Buffer.from(digestOf(party.seed_text), 'hex'))
  return differs('public', party.public, publicKeyOf(seed))
}

/** The bytes the signature of the named block case covers, as `signingBytes` makes them. */
function signingProblem(signing: unknown, blocks: unknown): string | null {
  if (!isRecord(signing) || !Array.isArray(blocks)) return 'holds no case to work out'
  const named = (blocks as unknown[]).find((vector) => isRecord(vector) && vector.name === signing.case)
  const signed = isRecord(named) ? named.signed : undefined
  if (!isRecord(signed) || !isRecord(signed.block)) return `names no block case with a signed block, ${JSON.stringify(signing.case)}`
  const bytes = Buffer.from(signingBytes(BLOCK_PURPOSE, signed.block)).toString('hex')
  return differs('signing_hex', signing.signing_hex, bytes)
}

/** What `problem` finds, or what it threw: a value no check can work with is a wrong case, and the other cases still run. */
function found(problem: () => string | null): string | null {
  try {
    return problem()
  } catch (error) {
    // why: the runner answers sentences, and a crafted file (a number that is not finite) must give one too.
    return `could not be worked out: ${String(error)}`
  }
}

/** A sentence for each case of `group` that `problem` finds wrong, or one for a group that is not a list of cases. */
export function groupProblems(group: string, cases: unknown, problem: (vector: Obj) => string | null): string[] {
  if (!Array.isArray(cases) || cases.length === 0) return [`${group} holds no case`]
  return (cases as unknown[]).flatMap((vector, i) => {
    if (!isRecord(vector)) return [`${group}[${i}] is not a case`]
    const wrong = found(() => problem(vector))
    return wrong === null ? [] : [`${group} ${String(vector.name)}: ${wrong}`]
  })
}

/** What is wrong with the two members every file of vectors starts with: its version, and each party's key. */
export function headProblems(v: unknown, parties: unknown): string[] {
  const named = isRecord(parties) ? Object.entries(parties).map(([name, party]) => ({ name, party })) : undefined
  return [...(v === 1 ? [] : ['v is not 1']), ...groupProblems('parties', named, ({ party }) => partyProblem(party))]
}

/**
 * What is wrong between `vectors` and this code, one sentence for each case that fails and an
 * empty list when all hold. It checks each party's key, each canonical case, the signing bytes,
 * each block, change and profile case against its check's verdict and, for a case that passes,
 * what the check answers about it. It reads no file, and throws on no value of JSON's.
 */
export function vectorProblems(vectors: unknown): string[] {
  if (!isRecord(vectors)) return ['the vectors are not an object']
  const { v, parties, canonical, signing, blocks, changes, profiles } = vectors
  const signingWrong = found(() => signingProblem(signing, blocks))
  return [
    ...headProblems(v, parties),
    ...groupProblems('canonical', canonical, canonicalProblem),
    ...(signingWrong === null ? [] : [`signing: ${signingWrong}`]),
    ...groupProblems('blocks', blocks, (vector) => signedProblem(vector, 'block', checkSignedBlock)),
    ...groupProblems('changes', changes, changeProblem),
    ...groupProblems('profiles', profiles, profileProblem),
  ]
}
