import { HANDLE_PURPOSE, RELEASE_PURPOSE, UNPUBLISH_PURPOSE, type DeviceRemoval, type DocumentCheck, type DocumentRefusal } from '@aleph/shared'
import { checkSignedHandleClaim, checkSignedHandleRelease, checkSignedTombstone } from './instance-documents.js'
import { isRecord, signingBytes } from './shapes.js'
import { differs, groupProblems, headProblems, signedProblem, type SignedVector, type VectorParty } from './vector-check.js'

// The vectors of the instance's three signed documents
// (packages/shared/fixtures/instance-vectors.json): their shape, and the runner that holds an
// implementation to them, built on `vector-check.ts`'s. Every name and text is invented.

/** One case of an instance's document. One that passes also holds the exact bytes its signature covers. */
export type InstanceVector = SignedVector<DocumentRefusal> & { signing_hex?: string }

/** The whole file (the N3 plan's section 4.13). */
export interface InstanceVectors {
  v: 1
  parties: Record<string, VectorParty>
  tombstones: InstanceVector[]
  claims: InstanceVector[]
  releases: InstanceVector[]
}

/** A group of the file: the member that holds a case's body, the purpose its signature was made for, and its check. */
interface Kind {
  member: string
  purpose: string
  check: (value: unknown, known: { removals: readonly DeviceRemoval[] }) => DocumentCheck
}

const TOMBSTONES: Kind = { member: 'tombstone', purpose: UNPUBLISH_PURPOSE, check: checkSignedTombstone }
const CLAIMS: Kind = { member: 'claim', purpose: HANDLE_PURPOSE, check: checkSignedHandleClaim }
const RELEASES: Kind = { member: 'release', purpose: RELEASE_PURPOSE, check: checkSignedHandleRelease }

/** One case: N2's check of a signed case, then, when it passes, the bytes its signature covers. */
function caseProblem(vector: Record<string, unknown>, { member, purpose, check }: Kind): string | null {
  // The body the check passed, which a case held as text has only once it is parsed.
  let body: unknown
  const wrong = signedProblem(vector, member, (value, known) => {
    const answer = check(value, known)
    if (answer.ok) body = (value as Record<string, unknown>)[member]
    return answer
  })
  if (wrong !== null || vector.expect !== 'ok') return wrong
  return differs('signing_hex', vector.signing_hex, Buffer.from(signingBytes(purpose, body)).toString('hex'))
}

/**
 * What is wrong between `vectors` and this code, one sentence for each case that fails and an
 * empty list when all hold. It checks each party's key, each case's verdict and, for a case that
 * passes, what the check answers about it and the bytes its signature covers. It reads no file,
 * and throws on no value of JSON's.
 */
export function instanceVectorProblems(vectors: unknown): string[] {
  if (!isRecord(vectors)) return ['the vectors are not an object']
  const { v, parties, tombstones, claims, releases } = vectors
  return [
    ...headProblems(v, parties),
    ...groupProblems('tombstones', tombstones, (vector) => caseProblem(vector, TOMBSTONES)),
    ...groupProblems('claims', claims, (vector) => caseProblem(vector, CLAIMS)),
    ...groupProblems('releases', releases, (vector) => caseProblem(vector, RELEASES)),
  ]
}
