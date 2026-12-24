import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { newSeed, publicKeyOf } from './keys.js'
import { isListWord, randomWords, requestWordOf, seedOf, wordsOf } from './recovery.js'
import { RECOVERY_WORDS } from './recovery-words.js'

// The cases are the 256-bit entries of the Trezor python-mnemonic vectors, copied into the
// fixture from that published file.
const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../shared/fixtures/identity-vectors.json'), 'utf8')) as {
  recovery: { cases: Array<{ entropy: string; words: string }> }
  documents: { request: { word: string; document: { device: string } } }
}
// A vector with 24 distinct words, so that swapping two of them changes the sheet.
const ENTROPY = '68a79eaca2324873eacc50cb9c6eca8cc68ea5d936f98787c60c7ebc74e6ce7c'
const hex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'))
const repeated = (byte: number): Uint8Array => new Uint8Array(32).fill(byte)
// Values of another type where a typed one is expected, as a caller past the types could give them.
const asText = (value: unknown): string => value as string
const asBytes = (value: unknown): Uint8Array => value as Uint8Array
const caseOf = (entropy: string): { entropy: string; words: string } => {
  const found = fixture.recovery.cases.find((c) => c.entropy === entropy)
  if (found === undefined) throw new Error(`No vector for ${entropy}`)
  return found
}
const phrase = (seed: Uint8Array): string => wordsOf(seed).join(' ')

describe('the word list', () => {
  it('is the BIP-39 English list: 2,048 words, 13,116 bytes, the published hash', () => {
    expect(RECOVERY_WORDS.length).toBe(2048)
    const file = RECOVERY_WORDS.join('\n') + '\n'
    expect(Buffer.byteLength(file)).toBe(13116)
    expect(createHash('sha256').update(file).digest('hex')).toBe('2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda')
  })

  it('has every word distinct in its first four letters', () => {
    const prefixes = new Set(RECOVERY_WORDS.map((word) => word.slice(0, 4)))
    expect(prefixes.size).toBe(2048)
  })
})

describe('wordsOf', () => {
  it('gives "abandon" 23 times and "art" for 32 zero bytes', () => {
    expect(wordsOf(repeated(0x00))).toEqual([...Array<string>(23).fill('abandon'), 'art'])
  })

  it('gives "zoo" 23 times and "vote" for 32 bytes of ff', () => {
    expect(wordsOf(repeated(0xff))).toEqual([...Array<string>(23).fill('zoo'), 'vote'])
  })

  it('holds the Trezor vectors of 256 bits of entropy', () => {
    expect(fixture.recovery.cases.length).toBe(8)
    for (const c of fixture.recovery.cases) {
      expect(phrase(hex(c.entropy)), c.entropy).toBe(c.words)
      expect(seedOf(c.words), c.entropy).toEqual(hex(c.entropy))
    }
    for (const entropy of ['7f'.repeat(32), '80'.repeat(32), '68a79eaca2324873eacc50cb9c6eca8cc68ea5d936f98787c60c7ebc74e6ce7c']) {
      expect(
        fixture.recovery.cases.some((c) => c.entropy === entropy),
        entropy,
      ).toBe(true)
    }
  })

  it('refuses a seed that is not 32 bytes', () => {
    expect(() => wordsOf(new Uint8Array(16))).toThrow('32 bytes')
    expect(() => wordsOf(asBytes('a'.repeat(32)))).toThrow('32 bytes')
  })
})

describe('seedOf', () => {
  it('returns the seed again for 100 random seeds', () => {
    for (let i = 0; i < 100; i++) {
      const seed = newSeed()
      expect(seedOf(phrase(seed))).toEqual(seed)
    }
  })

  const words = wordsOf(repeated(0x00))

  it('accepts capitals, line breaks, commas and extra spaces', () => {
    expect(seedOf(words.join('  ').toUpperCase())).toEqual(repeated(0))
    expect(seedOf(words.join(',\n'))).toEqual(repeated(0))
    expect(seedOf(`  ${words.join(' ')}  \n`)).toEqual(repeated(0))
  })

  it('accepts list numbers, with a dot, a bracket or a colon', () => {
    for (const mark of ['.', ')', ':', '']) {
      const numbered = words.map((word, i) => `${i + 1}${mark} ${word}`).join('\n')
      expect(seedOf(numbered), mark).toEqual(repeated(0))
    }
    expect(seedOf(words.map((word, i) => `${String(i + 1).padStart(2, '0')}.${word}`).join(' '))).toEqual(repeated(0))
  })

  it('accepts a word cut to its first four letters or more, and a short word whole', () => {
    const seed = hex(caseOf(ENTROPY).entropy)
    const cut = wordsOf(seed).map((word) => (word.length > 4 ? word.slice(0, 4) : word))
    expect(seedOf(cut.join(' '))).toEqual(seed)
    const five = wordsOf(seed).map((word) => word.slice(0, 5))
    expect(seedOf(five.join(' '))).toEqual(seed)
  })

  it('answers word-count for too few or too many words, or none', () => {
    expect(seedOf('')).toEqual({ reason: 'word-count' })
    expect(seedOf(words.slice(0, 23).join(' '))).toEqual({ reason: 'word-count' })
    expect(seedOf([...words, 'abandon'].join(' '))).toEqual({ reason: 'word-count' })
    expect(seedOf('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')).toEqual({ reason: 'word-count' })
  })

  it('answers word-count for a value that is not text, and never throws', () => {
    for (const typed of [null, undefined, 7, words] as unknown[]) expect(seedOf(typed as string), String(typed)).toEqual({ reason: 'word-count' })
  })

  it('answers unknown-word with the place and the text of the first bad word', () => {
    const typed = [...words]
    typed[6] = 'abandom'
    typed[9] = 'xyzzy'
    expect(seedOf(typed.join(' '))).toEqual({ reason: 'unknown-word', word: 7, text: 'abandom' })
    // Under four letters a word must be whole: "ab" is no prefix.
    const short = [...words]
    short[0] = 'ab'
    expect(seedOf(short.join(' '))).toEqual({ reason: 'unknown-word', word: 1, text: 'ab' })
  })

  it('answers checksum when every word is real and the last one is wrong', () => {
    const typed = [...words]
    typed[23] = 'zoo'
    expect(seedOf(typed.join(' '))).toEqual({ reason: 'checksum' })
    // Two words swapped in a real sheet change the bits, and the checksum catches nearly all of them.
    const sheet = wordsOf(hex(caseOf(ENTROPY).entropy))
    const swapped = [...sheet.slice(1, 2), ...sheet.slice(0, 1), ...sheet.slice(2)]
    expect(seedOf(swapped.join(' '))).toEqual({ reason: 'checksum' })
  })
})

describe('randomWords', () => {
  it('draws the number asked for, every one from the list', () => {
    const drawn = randomWords(4)
    expect(drawn.length).toBe(4)
    for (const word of drawn) expect(RECOVERY_WORDS).toContain(word)
    expect(randomWords(0)).toEqual([])
  })

  it('reaches the whole list over many draws and is not fixed', () => {
    const seen = new Set(randomWords(20000))
    expect(seen.size).toBeGreaterThan(1900)
    expect(randomWords(8).join(' ')).not.toBe(randomWords(8).join(' '))
  })
})

describe('requestWordOf', () => {
  it("reproduces the fixture's word, which is the list word at the first 11 bits of the key's SHA-256", () => {
    const { word, document } = fixture.documents.request
    expect(requestWordOf(document.device)).toBe(word)
    const digest = createHash('sha256').update(Buffer.from(document.device, 'hex')).digest()
    expect(RECOVERY_WORDS[(digest.readUInt8(0) << 3) | (digest.readUInt8(1) >> 5)]).toBe(word)
  })

  it('gives a word of the list for 100 random keys', () => {
    for (let i = 0; i < 100; i++) {
      const word = requestWordOf(publicKeyOf(newSeed()))
      expect(RECOVERY_WORDS).toContain(word)
      expect(isListWord(word)).toBe(true)
    }
  })
})

describe('isListWord', () => {
  it("accepts the list's words and refuses a slash, a dot, a capital, a prefix or other text", () => {
    expect(isListWord('abandon')).toBe(true)
    expect(isListWord('zoo')).toBe(true)
    for (const text of ['../abandon', 'abandon/x', 'abandon.json', '.', 'Abandon', 'aband', '', ' abandon', 'abandon ']) {
      expect(isListWord(text)).toBe(false)
    }
    expect(isListWord(asText(7))).toBe(false)
  })
})
