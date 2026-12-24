import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DeviceRecord, DeviceRequest, DeviceStatement } from '@aleph/shared'
import { beforeAll, describe, expect, it } from 'vitest'
import { codeKey, makeRequest, proofHolds, sealHolds, sealOf, verifyRequest } from './approval.js'
import { publicKeyOf, signBytes } from './keys.js'
import { RECOVERY_WORDS } from './recovery-words.js'
import { bodyOf, signingBytes } from './shapes.js'
import { makeDeviceStatement } from './statements.js'

// The documents were made by this package and are held here so that another implementation (the
// phone's Swift) can be held to the same bytes. Every seed is the SHA-256 of a fixed text.
interface Documents {
  person: { seed: string }
  device: { seed: string; public: string }
  statement: { document: DeviceStatement }
  request: { words: string[]; code: string; document: DeviceRequest; proof_bytes: string; signing_bytes: string }
  seal: { seal_bytes: string; seal: string }
}
const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../shared/fixtures/identity-vectors.json'), 'utf8')) as {
  documents: Documents
}
const { documents } = fixture

const seedOfText = (text: string): Uint8Array => new Uint8Array(createHash('sha256').update(text, 'utf8').digest())
const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const at = (stamp: string): number => Date.parse(stamp)
const MINUTE = 60_000
// Values of another type where a typed one is expected, as a caller past the types could give them.
const asText = (value: unknown): string => value as string
const asWords = (value: unknown): string[] => value as string[]

const ana = seedOfText('aleph test person 1')
const laptop = seedOfText('aleph test device 1')
const intruder = seedOfText('aleph test device 3')
const LAPTOP = publicKeyOf(laptop)
const WORDS = ['orbit', 'velvet', 'cactus', 'dolphin']
const ASKED = '2026-12-23T10:12:00Z'
const LABEL = { name: 'Bea’s laptop', platform: 'linux' } as const

let key: Uint8Array
let request: DeviceRequest
beforeAll(async () => {
  key = await codeKey(WORDS, LAPTOP)
  request = makeRequest(laptop, key, LABEL, at(ASKED))
})

describe('the fixture', () => {
  it('reproduces: the code key, the request with its proof, and the seal, with their bytes', async () => {
    expect(documents.request.words).toEqual(WORDS)
    for (const word of WORDS) expect(RECOVERY_WORDS).toContain(word)
    expect(hexOf(laptop)).toBe(documents.device.seed)
    expect(hexOf(await codeKey(documents.request.words, documents.device.public))).toBe(documents.request.code)
    expect(request).toEqual(documents.request.document)
    expect(hexOf(signingBytes('device-request-proof', bodyOf(request, 'proof', 'sig')))).toBe(documents.request.proof_bytes)
    expect(hexOf(signingBytes('device-request', bodyOf(request, 'sig')))).toBe(documents.request.signing_bytes)
    const statement = makeDeviceStatement(ana, LAPTOP, at('2026-12-23T10:15:00Z'))
    expect(statement).toEqual(documents.statement.document)
    expect(hexOf(signingBytes('device-approval-seal', statement))).toBe(documents.seal.seal_bytes)
    expect(sealOf(statement, key)).toBe(documents.seal.seal)
  })
})

describe('the code key and the proof', () => {
  it('passes with the right words, in any letter case', async () => {
    expect(proofHolds(request, key)).toBe(true)
    expect(proofHolds(request, await codeKey(['Orbit', 'VELVET', 'cactus', 'Dolphin'], LAPTOP))).toBe(true)
  })

  it('fails with any other four words: one changed, the same in another order, four others', async () => {
    for (const words of [
      ['orbit', 'velvet', 'cactus', 'dove'],
      ['velvet', 'orbit', 'cactus', 'dolphin'],
      ['zoo', 'zoo', 'zoo', 'zoo'],
      ['orbit', 'velvet', 'cactus'],
    ]) {
      expect(proofHolds(request, await codeKey(words, LAPTOP)), words.join(' ')).toBe(false)
    }
  })

  it('fails for a request whose device key was swapped, even when the new key signs it and the right words are typed', async () => {
    // Someone who can write to the folder copies the request under their own key. The person
    // types the words shown on the laptop, and the code key is made with the intruder's key.
    const body = { ...bodyOf(request, 'sig'), device: publicKeyOf(intruder) }
    const swapped = { ...body, sig: signBytes(intruder, signingBytes('device-request', body)) } as DeviceRequest
    expect(verifyRequest(swapped, at(ASKED))).toBe(true)
    expect(proofHolds(swapped, await codeKey(WORDS, swapped.device))).toBe(false)
    expect(proofHolds(swapped, key)).toBe(false)
  })

  it('fails when a field the proof covers changes, and for a proof that is not 64 hex characters', () => {
    expect(proofHolds({ ...request, name: 'Bea’s desktop' }, key)).toBe(false)
    expect(proofHolds({ ...request, requested_at: '2026-12-23T10:13:00Z' }, key)).toBe(false)
    expect(proofHolds({ ...request, proof: request.proof.toUpperCase() }, key)).toBe(false)
    expect(proofHolds({ ...request, proof: request.proof.slice(2) }, key)).toBe(false)
    expect(() => proofHolds({ ...request, name: '\ud800' }, key)).not.toThrow()
  })
})

describe('verifyRequest', () => {
  it('passes a request signed by its device, from its making to 30 minutes later', () => {
    expect(verifyRequest(request, at(ASKED))).toBe(true)
    expect(verifyRequest(request, at(ASKED) + 30 * MINUTE)).toBe(true)
  })

  it('fails a request older than 30 minutes, or more than 5 minutes ahead', () => {
    expect(verifyRequest(request, at(ASKED) + 30 * MINUTE + 1000)).toBe(false)
    expect(verifyRequest(request, at(ASKED) - 5 * MINUTE)).toBe(true)
    expect(verifyRequest(request, at(ASKED) - 5 * MINUTE - 1000)).toBe(false)
  })

  it('fails when a field changes or the signature is another key’s', () => {
    const changes: Record<string, unknown> = {
      v: 2,
      device: publicKeyOf(intruder),
      name: 'Bea’s desktop',
      platform: 'mac',
      requested_at: '2026-12-23T10:12:01Z',
      proof: 'ab'.repeat(32),
      sig: signBytes(intruder, signingBytes('device-request', bodyOf(request, 'sig'))),
    }
    for (const [name, value] of Object.entries(changes)) {
      expect(verifyRequest({ ...request, [name]: value }, at(ASKED)), name).toBe(false)
    }
  })

  it('refuses a malformed request, even when its device signed it, and never throws', () => {
    const signed = (body: Record<string, unknown>): Record<string, unknown> => ({ ...body, sig: signBytes(laptop, signingBytes('device-request', body)) })
    const base = bodyOf(request, 'sig')
    expect(verifyRequest(signed(base), at(ASKED))).toBe(true)
    for (const change of [{ name: 'n'.repeat(65) }, { platform: 'phone' }, { proof: 'short' }, { requested_at: '23 December 2026' }, { v: '1' }]) {
      expect(verifyRequest(signed({ ...base, ...change }), at(ASKED)), JSON.stringify(change)).toBe(false)
    }
    for (const junk of [null, 'request', [], { ...request, sig: 5 }, { ...request, name: '\ud800' }]) {
      expect(() => verifyRequest(junk, at(ASKED))).not.toThrow()
      expect(verifyRequest(junk, at(ASKED))).toBe(false)
    }
  })

  it('fails at a time that is not a number, and never takes it as any time', () => {
    for (const time of [Number.NaN, '2026-12-23T10:12:00Z', undefined] as unknown[]) {
      expect(verifyRequest(request, time as number), String(time)).toBe(false)
    }
  })

  it('cuts a long name to 64 code points without splitting a character', () => {
    const long = makeRequest(laptop, key, { name: '😀'.repeat(70), platform: 'mac' }, at(ASKED))
    expect(Array.from(long.name)).toHaveLength(64)
    expect(long.name).toBe('😀'.repeat(64))
    expect(verifyRequest(long, at(ASKED))).toBe(true)
  })
})

describe('values of the wrong type', () => {
  it('refuses to make a code key from a device that is not a key, or from words that are not strings', async () => {
    await expect(codeKey(WORDS, asText([LAPTOP]))).rejects.toThrow('A device key is 64 lowercase hex characters.')
    await expect(codeKey(WORDS, LAPTOP.toUpperCase())).rejects.toThrow('A device key is 64 lowercase hex characters.')
    await expect(codeKey(asWords([['orbit'], 'velvet', 'cactus', 'dolphin']), LAPTOP)).rejects.toThrow('Approval words are strings.')
  })

  it('refuses to make a request with a name that is not a string or a platform it does not know', () => {
    expect(() => makeRequest(laptop, key, { name: asText(['Bea']), platform: 'mac' }, at(ASKED))).toThrow('A request’s label')
    expect(() => makeRequest(laptop, key, { name: 'Bea’s laptop', platform: 'phone' as 'mac' }, at(ASKED))).toThrow('A request’s label')
  })
})

describe('the seal', () => {
  const statement = makeDeviceStatement(ana, LAPTOP, at('2026-12-23T10:15:00Z'))
  const recordWith = (seal: string | null, sealed: DeviceStatement = statement): DeviceRecord => ({
    v: 1,
    statement: sealed,
    name: LABEL.name,
    platform: LABEL.platform,
    seal,
  })

  it('holds under the key of the words the new computer showed', () => {
    expect(sealHolds(recordWith(sealOf(statement, key)), key)).toBe(true)
  })

  it('fails when it was made with other words', async () => {
    const other = await codeKey(['orbit', 'velvet', 'cactus', 'dove'], LAPTOP)
    expect(sealHolds(recordWith(sealOf(statement, other)), key)).toBe(false)
  })

  it('fails over another statement, and a null or malformed seal never holds', () => {
    const another = makeDeviceStatement(seedOfText('aleph test person 2'), LAPTOP, at('2026-12-23T10:15:00Z'))
    expect(sealHolds(recordWith(sealOf(statement, key), another), key)).toBe(false)
    expect(sealHolds(recordWith(null), key)).toBe(false)
    expect(sealHolds(recordWith(sealOf(statement, key).toUpperCase()), key)).toBe(false)
    expect(sealHolds(recordWith('seal'), key)).toBe(false)
  })
})
