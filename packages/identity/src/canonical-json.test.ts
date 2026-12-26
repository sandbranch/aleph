import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from './canonical-json.js'

// The sample and the number table are RFC 8785's (sections 3.2.2 to 3.2.4, Appendix B), copied
// into the fixture from the RFC's text.
const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../shared/fixtures/identity-vectors.json'), 'utf8')) as {
  canonicalJson: {
    sample: { input: string; output: string; bytes: string }
    numbers: Array<{ bits: string; json: string }>
  }
}

class Thing {
  readonly a = 1
}

describe('canonicalJson', () => {
  it('turns the sample of RFC 8785 section 3.2.2 into the canonical form of section 3.2.3', () => {
    const { input, output, bytes } = fixture.canonicalJson.sample
    const canonical = canonicalJson(JSON.parse(input))
    expect(canonical).toBe(output)
    expect(Buffer.from(canonical, 'utf8').toString('hex')).toBe(bytes)
  })

  it('writes the numbers of RFC 8785 Appendix B as the table gives them', () => {
    expect(fixture.canonicalJson.numbers.length).toBe(24)
    for (const { bits, json } of fixture.canonicalJson.numbers) {
      const view = new DataView(new ArrayBuffer(8))
      view.setBigUint64(0, BigInt(`0x${bits}`))
      expect(canonicalJson(view.getFloat64(0)), bits).toBe(json)
    }
  })

  it('sorts members by UTF-16 code unit, as the test data of section 3.2.3 requires', () => {
    // The data is the RFC's: its expected order of the values is Carriage Return, One,
    // Control, Latin Small Letter O With Diaeresis, Euro Sign, Emoji, Hebrew Letter Dalet.
    const data = JSON.parse(
      '{"\\u20ac":"Euro Sign","\\r":"Carriage Return","\\ufb33":"Hebrew Letter Dalet With Dagesh","1":"One",' +
        '"\\ud83d\\ude00":"Emoji: Grinning Face","\\u0080":"Control","\\u00f6":"Latin Small Letter O With Diaeresis"}',
    ) as Record<string, string>
    const order = [...canonicalJson(data).matchAll(/:"([^"]*)"/g)].map((match) => match[1]).join('|')
    expect(order).toBe('Carriage Return|One|Control|Latin Small Letter O With Diaeresis|Euro Sign|Emoji: Grinning Face|Hebrew Letter Dalet With Dagesh')
    // Plain RFC order too: "" < "a" < "aa" < "ab".
    expect(canonicalJson({ ab: 1, '': 2, aa: 3, a: 4 })).toBe('{"":2,"a":4,"aa":3,"ab":1}')
  })

  it('sorts nested objects and objects inside arrays, and keeps the order of an array', () => {
    expect(canonicalJson({ b: [{ y: 1, x: 2 }, 3, 'a'], a: { d: null, c: true } })).toBe('{"a":{"c":true,"d":null},"b":[{"x":2,"y":1},3,"a"]}')
  })

  it('writes the same text for the same value whatever order its members were made in', () => {
    expect(canonicalJson({ one: 1, two: 2 })).toBe(canonicalJson({ two: 2, one: 1 }))
  })

  it('accepts an object with no prototype and an empty one', () => {
    expect(canonicalJson(Object.assign(Object.create(null) as object, { a: 1 }))).toBe('{"a":1}')
    expect(canonicalJson({})).toBe('{}')
    expect(canonicalJson([])).toBe('[]')
  })

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['negative Infinity', Number.NEGATIVE_INFINITY],
    ['undefined', undefined],
    ['a function', () => 1],
    ['a symbol', Symbol('s')],
    ['a bigint', 10n],
    ['a Date', new Date(0)],
    ['a Map', new Map()],
    ['a class instance', new Thing()],
    ['a lone high surrogate', '\ud83d'],
    ['a lone low surrogate in a name', { '\ude00': 1 }],
    ['an undefined member', { a: undefined }],
    ['an undefined array item', [undefined]],
  ])('throws on %s', (_name, value) => {
    expect(() => canonicalJson(value)).toThrow('canonicalJson')
  })

  it('throws on a list with a hole, which has no JSON form, at its start, its end or inside a member', () => {
    // A hole is no item at all: without the check, `[ , "a"]` came out as `[,"a"]`, which isn't JSON.
    const leading: unknown[] = []
    leading[1] = 'a'
    const trailing: unknown[] = ['a']
    trailing.length = 2
    for (const value of [leading, trailing, { list: leading }]) expect(() => canonicalJson(value)).toThrow('canonicalJson: a list has a hole.')
    // A list that holds `null` where the hole was is JSON, and stays so.
    expect(canonicalJson([null, 'a'])).toBe('[null,"a"]')
  })
})
