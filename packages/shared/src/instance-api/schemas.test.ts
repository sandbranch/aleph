import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { z } from 'zod'
import type { DeviceRemoval, DeviceStatement, SignerProof, Statement } from '../types/identity.js'
import type * as instance from '../types/instance.js'
import type { ProfileBody, PublishedBlock, PublishedProperty, PublishedValue, PublishGrant, SignedBlock, SignedProfile } from '../types/published.js'
import { openApiDocument } from './openapi.js'
import * as schemas from './schemas.js'
import { signedBlock, signedHandleClaim, signedHandleRelease, signedProfile, signedTombstone, type Reads } from './schemas.js'

// The schema of each signed document is held to `@aleph/identity`'s judge over the vectors:
// what the judge accepts fits the schema, and what it calls malformed or of an unknown version
// doesn't. A case refused for another reason may go either way, since the schema names a
// statement's purpose, which the judge reports as `bad-statement`.

interface Case {
  name: string
  expect: string
  signed?: unknown
  text?: string
  other?: unknown
}

const here = import.meta.dirname

function groupsOf(file: string, names: readonly string[]): Record<string, Case[]> {
  const read = JSON.parse(readFileSync(path.resolve(here, '../../fixtures', file), 'utf8')) as Record<string, Case[]>
  return Object.fromEntries(names.map((name) => [name, read[name] ?? []]))
}

// N2's `changes` are left out, because no route carries a change.
const GROUPS: Record<string, Case[]> = {
  ...groupsOf('signed-block-vectors.json', ['blocks', 'profiles']),
  ...groupsOf('instance-vectors.json', ['tombstones', 'claims', 'releases']),
}

const SCHEMAS: ReadonlyArray<[string, z.ZodType]> = [
  ['blocks', signedBlock],
  ['profiles', signedProfile],
  ['tombstones', signedTombstone],
  ['claims', signedHandleClaim],
  ['releases', signedHandleRelease],
]

/** The documents a case holds: its one, parsed from text when held so, and the second card of the case that has two. */
function documentsOf(vector: Case): unknown[] {
  const first: unknown = vector.text === undefined ? vector.signed : JSON.parse(vector.text)
  return vector.other === undefined ? [first] : [first, vector.other]
}

describe.each(SCHEMAS)('the schema of %s', (group, schema) => {
  const cases = GROUPS[group] ?? []

  it('accepts every case the judge accepts', () => {
    const refused = cases.filter((vector) => vector.expect === 'ok' && documentsOf(vector).some((value) => !schema.safeParse(value).success))
    expect(refused.map((vector) => vector.name)).toEqual([])
  })

  it('refuses every case the judge calls malformed or of an unknown version', () => {
    const accepted = cases.filter(
      (vector) =>
        (vector.expect === 'malformed' || vector.expect === 'unknown-version') && documentsOf(vector).some((value) => schema.safeParse(value).success),
    )
    expect(accepted.map((vector) => vector.name)).toEqual([])
  })
})

describe('the schemas', () => {
  it('read more than 100 cases, so an empty file cannot pass', () => {
    expect(Object.values(GROUPS).flat().length).toBeGreaterThan(100)
  })

  it('take a grant of another purpose, which the judge refuses only where it reads the grant', () => {
    const blocks = GROUPS['blocks'] ?? []
    const read = blocks.find((vector) => vector.name === 'grant-wrong-purpose')
    expect(read?.expect).toBe('bad-grant')
    expect(signedBlock.safeParse(read?.signed).success).toBe(true)
    const stray = blocks.find((vector) => vector.name === 'own-block-with-grant')?.signed as { grant: object }
    expect(signedBlock.safeParse({ ...stray, grant: { ...stray.grant, purpose: 'device' } }).success).toBe(true)
    expect(signedBlock.safeParse({ ...stray, grant: { ...stray.grant, purpose: 1 } }).success).toBe(false)
  })

  it('hold a statement that arrives by itself to a statement’s shape, as it arrived', () => {
    const key = 'a'.repeat(64)
    const made = { v: 1, issuer: key, subject: key, issued_at: '2026-12-23T10:15:00Z', sig: 'b'.repeat(128) }
    const removal = { ...made, purpose: 'device-removal' }
    const devices = (statements: object[], removals: object[]) => schemas.devicesAnswer.safeParse({ person: key, statements, removals }).success
    expect(devices([{ ...made, purpose: 'device' }], [removal])).toBe(true)
    expect(schemas.deviceRemoval.safeParse(removal).success).toBe(true)
    // An object literal would set the prototype, so the member is parsed, as it arrives.
    const held = JSON.parse('{ "__proto__": 1 }') as object
    for (const extra of [held, { later: 0.5 }]) {
      expect(schemas.deviceRemoval.safeParse({ ...removal, ...extra }).success).toBe(false)
      expect(schemas.deviceStatement.safeParse({ ...made, purpose: 'device', ...extra }).success).toBe(false)
      expect(devices([{ ...made, purpose: 'device', ...extra }], [])).toBe(false)
      expect(devices([], [{ ...removal, ...extra }])).toBe(false)
    }
  })

  it('take neither . nor .. as an id, in a path or in a body', () => {
    expect(['.', '..'].filter((id) => schemas.blockId.safeParse(id).success)).toEqual([])
    expect(schemas.blockId.safeParse('...').success).toBe(true)
  })

  it('stay out of the main entry of the package', () => {
    expect(readFileSync(path.resolve(here, '../index.ts'), 'utf8')).not.toContain('instance-api')
  })
})

/**
 * A type without the index signature by which a loose object keeps the fields it doesn't know.
 * The interface goes through it too, which writes an intersection such as `PublishedValue` as
 * the one object `toEqualTypeOf` can compare.
 */
type Known<T> = T extends readonly unknown[]
  ? { [I in keyof T]: Known<T[I]> }
  : T extends object
    ? { [K in keyof T as string extends K ? (unknown extends T[K] ? never : K) : K]: Known<T[K]> }
    : T
type Read<S> = Known<Reads<S>>
type S = typeof schemas

// Checked by `pnpm typecheck`: vitest runs these lines without reading a type.
/** The type lines of N1’s and N2’s wire types. */
function wireTypes(): void {
  expectTypeOf<Read<S['statement']>>().toEqualTypeOf<Known<Statement<string>>>()
  expectTypeOf<Read<S['deviceStatement']>>().toEqualTypeOf<Known<DeviceStatement>>()
  expectTypeOf<Read<S['deviceRemoval']>>().toEqualTypeOf<Known<DeviceRemoval>>()
  expectTypeOf<Read<S['publishGrant']>>().toEqualTypeOf<Known<PublishGrant>>()
  expectTypeOf<Read<S['signerProof']>>().toEqualTypeOf<Known<SignerProof>>()
  // `type` is cast to `PrimitiveType` in the schema, which passes any lowercase word.
  expectTypeOf<Read<S['publishedValue']>>().toEqualTypeOf<Known<PublishedValue>>()
  expectTypeOf<Read<S['publishedProperty']>>().toEqualTypeOf<Known<PublishedProperty>>()
  expectTypeOf<Read<S['publishedBlock']>>().toEqualTypeOf<Known<PublishedBlock>>()
  expectTypeOf<Read<S['signedBlock']>>().toEqualTypeOf<Known<SignedBlock>>()
  expectTypeOf<Read<S['profileBody']>>().toEqualTypeOf<Known<ProfileBody>>()
  expectTypeOf<Read<S['signedProfile']>>().toEqualTypeOf<Known<SignedProfile>>()
}

/** The type lines of the instance’s documents. */
function instanceDocuments(): void {
  expectTypeOf<Read<S['tombstoneBody']>>().toEqualTypeOf<Known<instance.TombstoneBody>>()
  expectTypeOf<Read<S['signedTombstone']>>().toEqualTypeOf<Known<instance.SignedTombstone>>()
  expectTypeOf<Read<S['handleClaimBody']>>().toEqualTypeOf<Known<instance.HandleClaimBody>>()
  expectTypeOf<Read<S['signedHandleClaim']>>().toEqualTypeOf<Known<instance.SignedHandleClaim>>()
  expectTypeOf<Read<S['handleReleaseBody']>>().toEqualTypeOf<Known<instance.HandleReleaseBody>>()
  expectTypeOf<Read<S['signedHandleRelease']>>().toEqualTypeOf<Known<instance.SignedHandleRelease>>()
}

/** The type lines of what an instance answers and is sent. */
function answers(): void {
  expectTypeOf<Read<S['instanceError']>>().toEqualTypeOf<Known<instance.InstanceError>>()
  expectTypeOf<Read<S['errorAnswer']>>().toEqualTypeOf<Known<instance.ErrorAnswer>>()
  expectTypeOf<Read<S['instanceLimits']>>().toEqualTypeOf<Known<instance.InstanceLimits>>()
  expectTypeOf<Read<S['instanceInfo']>>().toEqualTypeOf<Known<instance.InstanceInfo>>()
  expectTypeOf<Read<S['writeBlocksBody']>>().toEqualTypeOf<Known<instance.WriteBlocksBody>>()
  expectTypeOf<Read<S['writeBlocksAnswer']>>().toEqualTypeOf<Known<instance.WriteBlocksAnswer>>()
  expectTypeOf<Read<S['blockSummary']>>().toEqualTypeOf<Known<instance.BlockSummary>>()
  expectTypeOf<Read<S['blockListAnswer']>>().toEqualTypeOf<Known<instance.BlockListAnswer>>()
  expectTypeOf<Read<S['treeAnswer']>>().toEqualTypeOf<Known<instance.TreeAnswer>>()
  expectTypeOf<Read<S['claimAnswer']>>().toEqualTypeOf<Known<instance.ClaimAnswer>>()
  expectTypeOf<Read<S['handleAnswer']>>().toEqualTypeOf<Known<instance.HandleAnswer>>()
  expectTypeOf<Read<S['authorAnswer']>>().toEqualTypeOf<Known<instance.AuthorAnswer>>()
  expectTypeOf<Read<S['releaseAnswer']>>().toEqualTypeOf<Known<instance.ReleaseAnswer>>()
  expectTypeOf<Read<S['devicesAnswer']>>().toEqualTypeOf<Known<instance.DevicesAnswer>>()
  expectTypeOf<Read<S['removalAnswer']>>().toEqualTypeOf<Known<instance.RemovalAnswer>>()
  expectTypeOf<Read<S['wellKnownAnswer']>>().toEqualTypeOf<Known<instance.WellKnownAnswer>>()
}

describe('the types of the schemas', () => {
  it('are held for every component, optional members included', () => {
    wireTypes()
    instanceDocuments()
    answers()
    // 33 lines above, and `healthAnswer` and `apiDocumentAnswer`, which no interface describes.
    const { components } = openApiDocument() as { components: { schemas: object } }
    expect(Object.keys(components.schemas)).toHaveLength(35)
  })
})
