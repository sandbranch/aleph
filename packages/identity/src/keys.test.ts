import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newSeed, publicKeyOf, signBytes, verifyBytes } from './keys.js'

interface Ed25519Case {
  name: string
  seed: string
  public: string
  message: string
  signature: string
}
// The cases are RFC 8032 section 7.1's test vectors, copied into the fixture from the RFC's text.
const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../shared/fixtures/identity-vectors.json'), 'utf8')) as {
  ed25519: { cases: [Ed25519Case, Ed25519Case, Ed25519Case] }
}
const hex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'))
// Values of another type where a typed one is expected, as a caller past the types could give them.
const asText = (value: unknown): string => value as string
const asBytes = (value: unknown): Uint8Array => value as Uint8Array

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ed25519 keys', () => {
  it('holds the published vectors', () => {
    expect(fixture.ed25519.cases.length).toBe(3)
    for (const c of fixture.ed25519.cases) {
      const seed = hex(c.seed)
      expect(publicKeyOf(seed), c.name).toBe(c.public)
      expect(signBytes(seed, hex(c.message)), c.name).toBe(c.signature)
      expect(verifyBytes(c.public, hex(c.message), c.signature), c.name).toBe(true)
    }
  })

  it('refuses a signature when a byte of the message, the signature or the key changes', () => {
    const [first, , c] = fixture.ed25519.cases
    const message = hex(c.message)
    expect(verifyBytes(c.public, message, c.signature)).toBe(true)
    const changed = Uint8Array.from(message, (byte, i) => (i === 0 ? byte ^ 1 : byte))
    expect(verifyBytes(c.public, changed, c.signature)).toBe(false)
    const flipped = (c.signature.startsWith('0') ? '1' : '0') + c.signature.slice(1)
    expect(verifyBytes(c.public, message, flipped)).toBe(false)
    expect(verifyBytes(first.public, message, c.signature)).toBe(false)
  })

  it('answers false, and never throws, for a key or signature that is malformed', () => {
    const [c] = fixture.ed25519.cases
    const empty = new Uint8Array()
    expect(verifyBytes('', empty, c.signature)).toBe(false)
    expect(verifyBytes(c.public.toUpperCase(), empty, c.signature)).toBe(false)
    expect(verifyBytes(c.public, empty, c.signature.slice(2))).toBe(false)
    expect(verifyBytes(c.public, empty, 'zz'.repeat(64))).toBe(false)
    // A point that is not on the curve is 64 hex characters and still must not throw.
    expect(() => verifyBytes('ff'.repeat(32), empty, c.signature)).not.toThrow()
  })

  it('answers false, and never throws, for a key, a message or a signature of the wrong type', () => {
    const [c] = fixture.ed25519.cases
    const message = hex(c.message)
    // A list of one hex text passes a regular expression's test, which prints its argument first.
    expect(verifyBytes(asText([c.public]), message, c.signature)).toBe(false)
    expect(verifyBytes(c.public, message, asText([c.signature]))).toBe(false)
    expect(verifyBytes(c.public, asBytes(c.message), c.signature)).toBe(false)
    expect(verifyBytes(asText(null), message, c.signature)).toBe(false)
  })

  it('wipes the copy of the seed it makes for the private key, once the key is made', () => {
    const concat = vi.spyOn(Buffer, 'concat')
    const seed = hex(fixture.ed25519.cases[0].seed)
    const bytes = new TextEncoder().encode('aleph')
    publicKeyOf(seed)
    signBytes(seed, bytes)
    const copies = concat.mock.results.map((result) => result.value as Buffer)
    expect(copies).toHaveLength(2)
    for (const copy of copies) expect(copy.every((byte) => byte === 0)).toBe(true)
    expect(Buffer.from(seed).toString('hex')).toBe(fixture.ed25519.cases[0].seed)
  })

  it('makes a new seed of 32 bytes that differs each time and signs and verifies', () => {
    const a = newSeed()
    const b = newSeed()
    expect(a.length).toBe(32)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false)
    const bytes = new TextEncoder().encode('aleph')
    expect(verifyBytes(publicKeyOf(a), bytes, signBytes(a, bytes))).toBe(true)
    expect(verifyBytes(publicKeyOf(b), bytes, signBytes(a, bytes))).toBe(false)
  })

  it('refuses a seed that is not 32 bytes', () => {
    expect(() => publicKeyOf(new Uint8Array(31))).toThrow('32 bytes')
    expect(() => signBytes(new Uint8Array(33), new Uint8Array())).toThrow('32 bytes')
    expect(() => publicKeyOf(asBytes('a'.repeat(32)))).toThrow('32 bytes')
  })
})
