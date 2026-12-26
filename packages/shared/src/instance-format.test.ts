import { describe, expect, it } from 'vitest'
import { DOMAIN, HANDLE_NAME, handleClaimProblems, handleReleaseProblems, statementProblems, tombstoneProblems } from './instance-format.js'

type Json = Record<string, unknown>

const KEY = 'a'.repeat(64)
const SIG = 'b'.repeat(128)
const AT = '2026-12-23T10:15:00Z'

const vouching = (over: Json = {}): Json => ({ v: 1, purpose: 'device', issuer: KEY, subject: KEY, issued_at: AT, sig: SIG, ...over })
const signer = (over: Json = {}): Json => ({ device: KEY, statement: vouching(), ...over })
const tombstone = (over: Json = {}): Json => ({ v: 1, id: 'reading-list', author: KEY, unpublished_at: AT, ...over })
const claim = (over: Json = {}): Json => ({ v: 1, name: 'ana', domain: 'aleph.example', author: KEY, claimed_at: AT, ...over })
const release = (over: Json = {}): Json => ({ v: 1, domain: 'aleph.example', author: KEY, released_at: AT, moved_to: 'other.example', ...over })

interface Document {
  member: string
  check: (value: unknown) => string[]
  body: (over?: Json) => Json
  signed: (over?: Json) => Json
}

const document = (member: string, check: Document['check'], body: Document['body'], beside: Json): Document => ({
  member,
  check,
  body,
  signed: (over = {}) => ({ [member]: body(), sig: SIG, signer: signer(), ...beside, ...over }),
})

const GRANT = { grant: { v: 1, purpose: 'publish-grant', issuer: KEY, subject: KEY, issued_at: AT, sig: SIG } }
const TOMBSTONE = document('tombstone', tombstoneProblems, tombstone, GRANT)
const CLAIM = document('claim', handleClaimProblems, claim, GRANT)
const RELEASE = document('release', handleReleaseProblems, release, {})

/** A copy of `object` with one member gone. */
const without = (object: Json, name: string): Json => Object.fromEntries(Object.entries(object).filter(([key]) => key !== name))

/** The field each sentence names, which is its first word. */
const fields = (problems: string[]): string[] => problems.map((problem) => problem.split(' ')[0] ?? '')

/** The fields named when the body of `of` changes by `over`. */
const bodyFields = (of: Document, over: Json): string[] => fields(of.check(of.signed({ [of.member]: of.body(over) })))

describe.each([
  ['tombstoneProblems', TOMBSTONE],
  ['handleClaimProblems', CLAIM],
  ['handleReleaseProblems', RELEASE],
])('%s, what every document is held to', (_name, of) => {
  it('passes a well-formed document', () => {
    expect(of.check(of.signed())).toEqual([])
  })

  it('lets a field it does not know through, in the body and beside it', () => {
    const later = { days: [0, Number.MAX_SAFE_INTEGER], note: 'a later version', none: null }
    expect(of.check(of.signed({ [of.member]: of.body({ later }), later }))).toEqual([])
  })

  it.each([null, 'a document', [{}], 7, undefined])('gives one problem for %j, and does not throw', (value) => {
    expect(of.check(value)).toHaveLength(1)
  })

  it.each([undefined, null, 'a body', [{}]])('refuses a body that is %j', (body) => {
    expect(of.check(of.signed({ [of.member]: body }))).toEqual([`${of.member} is not an object`])
  })

  it.each([2, 0, '1', null])('refuses v %j, which is not the integer 1', (v) => {
    expect(bodyFields(of, { v })).toContain(`${of.member}.v`)
  })

  it('refuses a body with no v', () => {
    expect(fields(of.check(of.signed({ [of.member]: without(of.body(), 'v') })))).toEqual([`${of.member}.v`])
  })

  it.each(['A'.repeat(64), 'a'.repeat(63), `${KEY}\n`, null, undefined])('refuses the author %j', (author) => {
    expect(bodyFields(of, { author })).toEqual([`${of.member}.author`])
  })

  it.each(['b'.repeat(127), 'B'.repeat(128), null, undefined])('refuses the sig %j', (sig) => {
    expect(fields(of.check(of.signed({ sig })))).toEqual(['sig'])
  })

  it.each([null, 'a proof', undefined])('refuses a signer that is %j', (proof) => {
    expect(fields(of.check(of.signed({ signer: proof })))).toEqual(['signer'])
  })

  it('refuses a signer whose device is not a key, and one with no statement', () => {
    expect(fields(of.check(of.signed({ signer: signer({ device: 'a-laptop' }) })))).toEqual(['signer.device'])
    expect(fields(of.check(of.signed({ signer: signer({ statement: null }) })))).toEqual(['signer.statement'])
  })

  it.each(['v', 'purpose', 'issuer', 'subject', 'issued_at', 'sig'])('refuses a signer’s statement whose %s is not a statement’s', (field) => {
    expect(fields(of.check(of.signed({ signer: signer({ statement: vouching({ [field]: null }) }) })))).toEqual([`signer.statement.${field}`])
  })

  it.each([1.5, -1, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY])('refuses the number %d wherever it sits', (number) => {
    expect(bodyFields(of, { later: [number] })).toEqual([`${of.member}.later[0]`])
    expect(fields(of.check(of.signed({ later: { number } })))).toEqual(['later.number'])
    expect(fields(of.check(of.signed({ signer: signer({ statement: vouching({ weight: number }) }) })))).toEqual(['signer.statement.weight'])
  })

  it.each([
    ['a lone high surrogate', '\ud800'],
    ['a lone low surrogate', '\udc00'],
  ])('refuses %s in a string or a member name, wherever it sits', (_half, half) => {
    expect(of.check(of.signed({ [of.member]: of.body({ later: half }) }))).toEqual([`${of.member}.later is not well-formed text`])
    expect(of.check(of.signed({ [of.member]: of.body({ [half]: 1 }) }))).toEqual([`${of.member} holds a member name that is not well-formed text`])
    expect(of.check(of.signed({ later: half }))).toEqual(['later is not well-formed text'])
    expect(of.check(of.signed({ [half]: 1 }))).toEqual([expect.stringMatching(/^the signed .+ holds a member name that is not well-formed text$/)])
  })

  it('refuses a member named __proto__, wherever it sits', () => {
    // An object literal would set the prototype, so the member is parsed, as it arrives.
    const held = JSON.parse('{ "__proto__": 1 }') as Json
    const says = ' holds a member named __proto__, which a reader would lose'
    expect(of.check(of.signed({ [of.member]: of.body({ later: held }) }))).toEqual([`${of.member}.later${says}`])
    expect(of.check(of.signed({ later: [held] }))).toEqual([`later[0]${says}`])
  })

  it('gives one problem for a body that refers to itself', () => {
    const body = of.body()
    body['again'] = body
    expect(of.check(of.signed({ [of.member]: body }))).toEqual([`${of.member}.again refers to itself`])
  })
})

describe('statementProblems, a statement that arrives by itself', () => {
  const statement = (over: Json = {}): Json => ({ v: 1, purpose: 'device', issuer: KEY, subject: KEY, issued_at: AT, sig: SIG, ...over })

  it.each(['device', 'device-removal'])('passes a statement of purpose %s, and a field it does not know', (purpose) => {
    expect(statementProblems(statement({ purpose, later: { days: [0, 7], none: null } }))).toEqual([])
  })

  it.each([null, 'a statement', [{}], 7, undefined])('gives one problem for %j, and does not throw', (value) => {
    expect(statementProblems(value)).toEqual(['the statement is not an object'])
  })

  it.each([
    ['v', 2],
    ['purpose', 7],
    ['issuer', 'A'.repeat(64)],
    ['subject', 'a'.repeat(63)],
    ['issued_at', '2026-02-30T10:15:00Z'],
    ['sig', 'b'.repeat(127)],
  ])('refuses %s %j, and its absence', (field, value) => {
    expect(fields(statementProblems(statement({ [field]: value })))).toContain(field)
    expect(fields(statementProblems(without(statement(), field)))).toEqual([field])
  })

  it('refuses a number that is not whole, wherever it sits', () => {
    expect(fields(statementProblems(statement({ later: [{ weight: 0.5 }] })))).toEqual(['later[0].weight'])
  })

  it('refuses text that is not well formed, in a string or a member name', () => {
    expect(statementProblems(statement({ later: '\ud800' }))).toEqual(['later is not well-formed text'])
    expect(statementProblems(statement({ '\udc00': 1 }))).toEqual(['the statement holds a member name that is not well-formed text'])
  })

  it('refuses a member named __proto__, wherever it sits', () => {
    // An object literal would set the prototype, so the member is parsed, as it arrives.
    const held = JSON.parse('{ "__proto__": 1 }') as Json
    const says = ' holds a member named __proto__, which a reader would lose'
    expect(statementProblems({ ...statement(), ...held })).toEqual([`the statement${says}`])
    expect(statementProblems(statement({ later: held }))).toEqual([`later${says}`])
  })
})

describe('the id of a request to unpublish', () => {
  it.each(['.', '..'])('is never %j', (id) => {
    expect(tombstoneProblems(TOMBSTONE.signed({ tombstone: tombstone({ id }) }))).toEqual([`tombstone.id is "${id}", which a URL reads as a step in its path`])
  })
})

describe.each([
  ['tombstoneProblems', TOMBSTONE, 'unpublished_at'],
  ['handleClaimProblems', CLAIM, 'claimed_at'],
  ['handleReleaseProblems', RELEASE, 'released_at'],
])('%s, its time', (_name, of, time) => {
  it.each(['2026-12-23T10:15:00.000Z', '2026-12-23T10:15:00+01:00', '2026-02-30T10:15:00Z', '2026-12-23', 0, null, undefined])('refuses %j', (at) => {
    expect(bodyFields(of, { [time]: at })).toEqual([`${of.member}.${time}`])
  })
})

describe.each([
  ['tombstoneProblems', TOMBSTONE],
  ['handleClaimProblems', CLAIM],
])('%s, the grant', (_name, of) => {
  it('passes with none', () => {
    expect(of.check(without(of.signed(), 'grant'))).toEqual([])
  })

  it.each([null, 'a grant', [{}]])('refuses a grant that is %j', (grant) => {
    expect(fields(of.check(of.signed({ grant })))).toEqual(['grant'])
  })
})

describe('tombstoneProblems', () => {
  it.each(['two words', '', 'x'.repeat(129), 'a/b', 'id\n', 12, null, undefined])('refuses the id %j', (id) => {
    expect(bodyFields(TOMBSTONE, { id })).toEqual(['tombstone.id'])
  })
})

describe('handleClaimProblems', () => {
  it.each(['an', 'Ana', null, undefined])('refuses the name %j', (name) => {
    expect(bodyFields(CLAIM, { name })).toEqual(['claim.name'])
  })

  it.each(['aleph.example/x', null, undefined])('refuses the domain %j', (domain) => {
    expect(bodyFields(CLAIM, { domain })).toEqual(['claim.domain'])
  })
})

describe('handleReleaseProblems', () => {
  it('passes a request that says no new place', () => {
    expect(handleReleaseProblems(RELEASE.signed({ release: without(release(), 'moved_to') }))).toEqual([])
  })

  it.each(['aleph.example/x', null, undefined])('refuses the domain %j', (domain) => {
    expect(bodyFields(RELEASE, { domain })).toEqual(['release.domain'])
  })

  it.each(['other.example/x', '', null, 7])('refuses the moved_to %j', (moved_to) => {
    expect(bodyFields(RELEASE, { moved_to })).toEqual(['release.moved_to'])
  })

  it('does not hold a grant beside it to any form', () => {
    expect(handleReleaseProblems(RELEASE.signed({ grant: 'a grant' }))).toEqual([])
  })
})

describe('HANDLE_NAME', () => {
  it.each(['ana', 'a1b', 'reading-list-2', 'x'.repeat(32)])('passes %j', (name) => {
    expect(HANDLE_NAME.test(name)).toBe(true)
  })

  it.each(['an', 'Ana', '-ana', 'ana-', 'a--b', 'ana_b', 'x'.repeat(33), 'ana\n'])('refuses %j', (name) => {
    expect(HANDLE_NAME.test(name)).toBe(false)
  })
})

describe('DOMAIN', () => {
  it.each(['aleph.example', 'localhost:3001'])('passes %j', (domain) => {
    expect(DOMAIN.test(domain)).toBe(true)
  })

  it.each(['Aleph.example', 'aleph.example/x', 'https://aleph.example', '', 'aleph.example\n'])('refuses %j', (domain) => {
    expect(DOMAIN.test(domain)).toBe(false)
  })
})

describe.each([
  ['a request to unpublish', TOMBSTONE],
  ['a claim of a name', CLAIM],
])('the grant beside %s', (_name, of) => {
  it('is held to a publishing grant’s shape', () => {
    expect(fields(of.check(of.signed({ grant: { v: 1, purpose: 'publish-grant' } })))).toEqual([
      'grant.issuer',
      'grant.subject',
      'grant.issued_at',
      'grant.sig',
    ])
  })
})
