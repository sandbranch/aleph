import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { Secret } from './secret.js'

const bytes = (): Uint8Array => new Uint8Array([1, 2, 3, 4])

describe('Secret', () => {
  it('shows nothing when converted, serialized, inspected or templated', () => {
    const secret = new Secret(bytes())
    expect(String(secret)).toBe('[secret]')
    expect(JSON.stringify(secret)).toBe('"[secret]"')
    expect(JSON.stringify({ seed: secret })).toBe('{"seed":"[secret]"}')
    expect(inspect(secret)).toBe('[secret]')
    expect(inspect({ seed: secret })).toBe('{ seed: [secret] }')
    // The lint refuses a bare template expression of a class; join converts the same way.
    expect([secret].join(', ')).toBe('[secret]')
  })

  it('hands the bytes to use() and returns what the function returns', () => {
    const secret = new Secret(bytes())
    expect(secret.use((held) => held.length)).toBe(4)
    expect(secret.use((held) => Array.from(held))).toEqual([1, 2, 3, 4])
  })

  it("zeroes the caller's bytes on wipe and refuses use after it", () => {
    const held = bytes()
    const secret = new Secret(held)
    secret.wipe()
    expect(Array.from(held)).toEqual([0, 0, 0, 0])
    expect(() => secret.use((b) => b.length)).toThrow('wiped')
  })
})
