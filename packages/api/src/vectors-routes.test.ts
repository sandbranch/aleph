// The vectors of the published format and of the instance's three documents, each sent to the
// real routes of an instance as a sender would: every case that passes is stored, and every
// other is refused with the code the case names. The two files are those `@aleph/identity`
// holds itself to (docs/formats/signed-block.md). Every name and text in them is invented.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkSignedBlock, checkSignedProfile, type InstanceVectors, type SignedBlockVectors } from '@aleph/identity'
import type { DeviceRemoval, SignedBlock } from '@aleph/shared'
import { afterEach, describe, expect, it } from 'vitest'
import { claimOf } from './test-support/documents.js'
import { startTestInstance } from './test-support/instance.js'
import { beaLaptop, beasGrant, bookshops } from './test-support/parties.js'

const read = (file: string): unknown => JSON.parse(readFileSync(resolve(import.meta.dirname, '../../shared/fixtures', file), 'utf8'))
const published = read('signed-block-vectors.json') as SignedBlockVectors
const documents = read('instance-vectors.json') as InstanceVectors

type Instance = Awaited<ReturnType<typeof startTestInstance>>

/** A case's document as the text it is sent as, and the removals its reader knows. */
interface Case {
  signed?: object
  text?: string
  removals: readonly DeviceRemoval[]
}
const textOf = ({ text, signed }: Case): string => text ?? JSON.stringify(signed)

const started: Instance[] = []
/** How many cases ran, so that a file read as empty, or a group skipped, can't pass. */
let ran = 0

afterEach(async () => {
  await Promise.all(started.splice(0).map((instance) => instance.close()))
})

/** A new instance that knows nobody. */
async function fresh(): Promise<Instance> {
  const instance = await startTestInstance()
  started.push(instance)
  return instance
}

/** The members the cases read of an answer. */
interface Answer {
  error?: { code: string }
  published?: string[]
  unpublished?: string[]
  profile?: unknown
  result?: string
}

/** Sends JSON text as it stands, and answers what came back with `ok` or its refusal's code. */
async function send(instance: Instance, method: 'GET' | 'POST' | 'PUT', path: string, body?: string) {
  const init = body === undefined ? { method } : { method, body, headers: { 'content-type': 'application/json' } }
  const response = await fetch(`${instance.origin}${path}`, init)
  const answer = (await response.json()) as Answer
  return { answer, verdict: response.status === 200 ? 'ok' : (answer.error?.code ?? String(response.status)) }
}

/** Gives the instance each removal the case's reader knows, whatever it answers to them. */
async function tell(instance: Instance, removals: readonly DeviceRemoval[]): Promise<void> {
  for (const removal of removals) {
    await send(instance, 'PUT', `/v1/people/${removal.issuer}/removals/${removal.subject}`, JSON.stringify(removal))
  }
}

/** An instance on which Ana holds `ana`, and the shared node `bookshops`, claimed by Bea with her grant. */
async function named(anaClaim: unknown = claimOf('ana')): Promise<Instance> {
  const instance = await fresh()
  for (const [name, claim] of [
    ['ana', anaClaim],
    ['bookshops', claimOf('bookshops', { author: bookshops, by: beaLaptop, grant: beasGrant })],
  ] as const) {
    expect((await send(instance, 'PUT', `/v1/handles/${name}`, JSON.stringify(claim))).verdict).toBe('ok')
  }
  return instance
}

describe('the block cases, sent to the write route', () => {
  it.each(published.blocks)('$name', async (vector) => {
    ran++
    const instance = await named()
    await tell(instance, vector.removals)
    const written = await send(instance, 'POST', '/v1/blocks', `{"publish":[${textOf(vector)}]}`)
    expect(written.verdict).toBe(vector.expect)
    if (vector.expect !== 'ok') return
    expect(written.answer.published).toEqual(['stored'])
    const { block } = JSON.parse(textOf(vector)) as SignedBlock
    const stored = await send(instance, 'GET', `/v1/blocks/${block.author}/${block.id}`)
    expect(checkSignedBlock(stored.answer, { removals: [] })).toMatchObject({ ok: true, fingerprint: vector.fingerprint })
  })
})

/** The fingerprint of a card that passes its check, or nothing. */
function cardFingerprint(card: unknown): string | undefined {
  const checked = checkSignedProfile(card, { removals: [] })
  return checked.ok ? checked.fingerprint : undefined
}

async function cardHeld(instance: Instance, author: string): Promise<string | undefined> {
  const { answer } = await send(instance, 'GET', `/v1/authors/${author}`)
  return cardFingerprint(answer.profile)
}

const writeCard = (instance: Instance, text: string) => send(instance, 'POST', '/v1/blocks', `{"profile":${text}}`)

describe('the card cases, sent to the write route', () => {
  it.each(published.profiles.filter((vector) => vector.other === undefined))('$name', async (vector) => {
    ran++
    const instance = await named()
    await tell(instance, vector.removals)
    const written = await writeCard(instance, textOf(vector))
    expect(written.verdict).toBe(vector.expect)
    if (vector.expect !== 'ok') return
    expect(written.answer.profile).toBe('stored')
    expect(await cardHeld(instance, vector.author ?? '')).toBe(vector.fingerprint)
  })

  it.each(published.profiles.filter((vector) => vector.other !== undefined))('$name, in either order', async (vector) => {
    ran++
    const cards = [vector.signed, vector.other]
    for (const [first, second] of [cards, [...cards].reverse()]) {
      const instance = await named()
      await tell(instance, vector.removals)
      expect((await writeCard(instance, JSON.stringify(first))).answer.profile).toBe('stored')
      const next = await writeCard(instance, JSON.stringify(second))
      const kept = cardFingerprint(second) === vector.fingerprint
      expect(next.verdict === 'ok' ? next.answer.profile : next.verdict).toBe(kept ? 'stored' : 'stale')
      expect(await cardHeld(instance, vector.author ?? '')).toBe(vector.fingerprint)
    }
  })
})

/** A member of a case's body, read from the text it is sent as. */
const inBody = (vector: Case, body: string, member: string): string =>
  (JSON.parse(textOf(vector)) as Record<string, Record<string, string>>)[body]?.[member] ?? ''

describe('the instance’s own cases, each sent to its route', () => {
  it.each(documents.tombstones)('$name', async (vector) => {
    ran++
    const instance = await named()
    await tell(instance, vector.removals)
    const written = await send(instance, 'POST', '/v1/blocks', `{"unpublish":[${textOf(vector)}]}`)
    expect(written.verdict).toBe(vector.expect)
    expect(written.answer.unpublished).toEqual(vector.expect === 'ok' ? ['unpublished'] : undefined)
  })

  it.each(documents.claims)('$name', async (vector) => {
    ran++
    // A claim that passes needs its name free. A refused one is judged the same on an instance with names, and a removal is stored only for someone known.
    const instance = vector.expect === 'ok' ? await fresh() : await named()
    await tell(instance, vector.removals)
    const name = encodeURIComponent(inBody(vector, 'claim', 'name'))
    const claimed = await send(instance, 'PUT', `/v1/handles/${name}`, textOf(vector))
    expect(claimed.verdict).toBe(vector.expect)
    expect(claimed.answer.result).toBe(vector.expect === 'ok' ? 'claimed' : undefined)
  })

  it.each(documents.releases)('$name', async (vector) => {
    ran++
    // Ana holds the name of the file's own claim, signed before every release in it.
    const instance = await named(documents.claims[0]?.signed)
    await tell(instance, vector.removals)
    const left = await send(instance, 'POST', `/v1/authors/${inBody(vector, 'release', 'author')}/release`, textOf(vector))
    expect(left.verdict).toBe(vector.expect)
    expect(left.answer.result).toBe(vector.expect === 'ok' ? 'released' : undefined)
  })
})

it('ran every case of both files', () => {
  const { blocks, profiles } = published
  const { tombstones, claims, releases } = documents
  expect(ran).toBe([blocks, profiles, tombstones, claims, releases].reduce((sum, group) => sum + group.length, 0))
  expect(ran).toBeGreaterThan(100)
})
