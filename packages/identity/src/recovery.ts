import { createHash, randomInt } from 'node:crypto'
import { RECOVERY_WORD_COUNT, type PublicKeyHex } from '@aleph/shared'
import { SEED_BYTES } from './keys.js'
import { RECOVERY_WORDS } from './recovery-words.js'

/** Why a typed sheet did not give a seed. `word` is the 1-based place of the word that failed. */
export interface SeedFailure {
  reason: 'word-count' | 'unknown-word' | 'checksum'
  word?: number
  text?: string
}

const BITS_PER_WORD = 11
const CHECKSUM_BITS = (SEED_BYTES * 8) / 32
const INDEX_OF = new Map(RECOVERY_WORDS.map((word, index) => [word, index]))
const INDEX_BY_PREFIX = new Map(RECOVERY_WORDS.map((word, index) => [word.slice(0, 4), index]))

function wordAt(index: number): string {
  const word = RECOVERY_WORDS[index]
  if (word === undefined) throw new Error(`No word is at place ${index}.`)
  return word
}

/** The first byte of the seed's SHA-256. The hash is zeroed once its byte is read. */
function checksumByte(seed: Uint8Array): number {
  const digest = createHash('sha256').update(seed).digest()
  const byte = digest.readUInt8(0)
  digest.fill(0)
  return byte
}

/**
 * The 24 words of a 32-byte seed, as BIP-39 encodes 256 bits of entropy: the seed's bits
 * followed by the first 8 bits of its SHA-256, cut into 11-bit numbers that each pick a word.
 */
export function wordsOf(seed: Uint8Array): string[] {
  const given: unknown = seed
  if (!(given instanceof Uint8Array) || given.length !== SEED_BYTES) throw new Error(`A seed is ${SEED_BYTES} bytes.`)
  const bytes = [...given, checksumByte(given)]
  let bits = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  // The list of numbers can be zeroed; the text of bits and the words are strings, which can't.
  bytes.fill(0)
  const words: string[] = []
  for (let i = 0; i < RECOVERY_WORD_COUNT; i++) {
    words.push(wordAt(parseInt(bits.slice(i * BITS_PER_WORD, (i + 1) * BITS_PER_WORD), 2)))
  }
  return words
}

/** The pieces of typed text that can be words: list numbers ("7.", "08)", "9:") are dropped. */
function tokensOf(text: string): string[] {
  const tokens: string[] = []
  for (const raw of text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[\s,;]+/)) {
    const token = raw.replace(/^\d+[.):-]*/, '')
    if (token !== '') tokens.push(token)
  }
  return tokens
}

/** The list place of a typed token: the whole word, or its first four letters or more. */
function placeOf(token: string): number | undefined {
  const whole = INDEX_OF.get(token)
  if (whole !== undefined) return whole
  if (token.length < 4) return undefined
  const index = INDEX_BY_PREFIX.get(token.slice(0, 4))
  return index !== undefined && wordAt(index).startsWith(token) ? index : undefined
}

/**
 * The seed that typed words stand for, or the reason they do not. Capitals, commas, list
 * numbers and a word cut to its first four letters or more are accepted. The checks run in
 * order: the count of words, then each word, then BIP-39's checksum.
 */
export function seedOf(text: string): Uint8Array | SeedFailure {
  const typed: unknown = text
  if (typeof typed !== 'string') return { reason: 'word-count' }
  const tokens = tokensOf(typed)
  if (tokens.length !== RECOVERY_WORD_COUNT) return { reason: 'word-count' }
  let bits = ''
  for (const [place, token] of tokens.entries()) {
    const index = placeOf(token)
    if (index === undefined) return { reason: 'unknown-word', word: place + 1, text: token }
    bits += index.toString(2).padStart(BITS_PER_WORD, '0')
  }
  const entropyBits = bits.length - CHECKSUM_BITS
  const seed = new Uint8Array(SEED_BYTES)
  for (let i = 0; i < SEED_BYTES; i++) seed[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2)
  if (checksumByte(seed) !== parseInt(bits.slice(entropyBits), 2)) {
    // Words that are nearly a sheet are nearly a key: the seed they made is zeroed before it is dropped.
    seed.fill(0)
    return { reason: 'checksum' }
  }
  return seed
}

/** `count` words drawn at random from the list, each with equal odds (`randomInt` is unbiased). */
export function randomWords(count: number): string[] {
  const words: string[] = []
  for (let i = 0; i < count; i++) words.push(wordAt(randomInt(RECOVERY_WORDS.length)))
  return words
}

/**
 * The word a computer's request is filed under: the word of the sheet's list at the number
 * made by the first 11 bits of the SHA-256 of the device's public key (its 32 bytes).
 */
export function requestWordOf(device: PublicKeyHex): string {
  const digest = createHash('sha256').update(Buffer.from(device, 'hex')).digest()
  const place = (digest.readUInt8(0) << 3) | (digest.readUInt8(1) >> 5)
  digest.fill(0)
  return wordAt(place)
}

/** Whether typed text is exactly a word of the list, so that no path is built from anything else. */
export function isListWord(word: string): boolean {
  const typed: unknown = word
  return typeof typed === 'string' && INDEX_OF.has(typed)
}
