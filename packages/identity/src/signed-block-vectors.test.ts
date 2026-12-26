import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { profileNameProblems, type BlockRefusal, type ChangeRefusal, type ProfileRefusal, type SignedProfile } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { verifyBytes } from './keys.js'
import { signingBytes } from './shapes.js'
import { buildSignedBlockVectors } from './vector-build.js'
import { vectorProblems, type SignedBlockVectors } from './vector-check.js'

const FIXTURE = resolve(import.meta.dirname, '../../shared/fixtures/signed-block-vectors.json')

/**
 * The characters a reader of the file could not see or tell apart, the newline and the plain
 * space aside: a string holds its newlines as `\n`, so a raw one only ends a line of the file.
 * The other spaces look like the plain one, and a combining accent looks like the letter that
 * holds it already.
 */
const UNSEEN = /(?![\n ])(?:[\p{Cc}\p{Cf}\p{Co}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}]|[\u{300}-\u{36F}]|\u{16FE4})/gu
/** One UTF-16 unit as JSON escapes it. */
const unitEscape = (unit: number): string => `\\u${unit.toString(16).padStart(4, '0')}`
/**
 * The file's text for `vectors`: indented JSON with every unseen character written as its escape,
 * two of them for one above U+FFFF, so it parses to the same value and shows all it holds.
 */
const fileText = (vectors: SignedBlockVectors): string =>
  `${JSON.stringify(vectors, null, 2).replace(UNSEEN, (found) => Array.from({ length: found.length }, (_, i) => unitEscape(found.charCodeAt(i))).join(''))}\n`

// The one run that writes the file. Every other run holds the committed file to the builder and the runner.
if (process.env['ALEPH_WRITE_FIXTURES'] === '1') writeFileSync(FIXTURE, fileText(buildSignedBlockVectors()))

const text = existsSync(FIXTURE) ? readFileSync(FIXTURE, 'utf8') : '{}'
const committed = JSON.parse(text) as SignedBlockVectors

/** The case of that name in a group of the committed file. */
function caseOf<T extends { name: string }>(group: T[], name: string): T {
  const found = group.find((vector) => vector.name === name)
  if (found === undefined) throw new Error(`The vectors hold no case ${name}.`)
  return found
}

/** A copy of the committed file with `edit` made to it. */
function edited(edit: (copy: SignedBlockVectors) => void): SignedBlockVectors {
  const copy = structuredClone(committed)
  edit(copy)
  return copy
}

/** A hex text with its last character changed. */
const broken = (hex: string): string => hex.slice(0, -1) + (hex.endsWith('0') ? '1' : '0')

describe('the committed vectors', () => {
  it('are what the builder makes', () => {
    expect(committed).toEqual(buildSignedBlockVectors())
  })

  it('hold no character a reader could not see, each one written as an escape', () => {
    expect(text.match(UNSEEN)).toBeNull()
    // Above U+FFFF the escape is the surrogate pair, which parses back to the one character.
    const tagged = JSON.stringify({ name: '\u{E0100}\u007f\u2028' })
    const written = fileText(JSON.parse(tagged) as SignedBlockVectors)
    expect(written).toContain('"\\udb40\\udd00\\u007f\\u2028"')
    expect(JSON.parse(written)).toEqual(JSON.parse(tagged))
  })

  it('hold against this code', () => {
    expect(vectorProblems(committed)).toEqual([])
  })

  it('hold 5 canonical, 42 block, 9 change and 44 profile cases, each with a name of its own', () => {
    const groups = [committed.canonical, committed.blocks, committed.changes, committed.profiles]
    expect(groups.map((group) => group.length)).toEqual([5, 42, 9, 44])
    const names = groups.flat().map((vector) => vector.name)
    expect(new Set(names).size).toBe(100)
  })

  it('refuse a block, a change and a card for every reason each has', () => {
    // Records, so that a reason added to a type and to no case fails the typecheck or this test.
    const block: Record<BlockRefusal, true> = {
      malformed: true,
      'unknown-version': true,
      'bad-statement': true,
      'wrong-device': true,
      'bad-signature': true,
      removed: true,
      'no-grant': true,
      'bad-grant': true,
    }
    const change: Record<ChangeRefusal, true> = {
      malformed: true,
      'unknown-version': true,
      'bad-statement': true,
      'wrong-device': true,
      'bad-signature': true,
      removed: true,
      'wrong-author': true,
      'bad-digest': true,
    }
    const card: Record<ProfileRefusal, true> = block
    expect(new Set(committed.blocks.map((vector) => vector.expect))).toEqual(new Set(['ok', ...Object.keys(block)]))
    expect(new Set(committed.changes.map((vector) => vector.expect))).toEqual(new Set(['ok', ...Object.keys(change)]))
    expect(new Set(committed.profiles.map((vector) => vector.expect))).toEqual(new Set(['ok', ...Object.keys(card)]))
  })

  it('break one rule of the name in each card refused for its name, so that a reader without that rule passes it', () => {
    const otherShapes = ['card-malformed-grant', 'card-proto-in-statement']
    const refusedForName = committed.profiles.filter((vector) => vector.expect === 'malformed' && !otherShapes.includes(vector.name))
    const problems = refusedForName.map((vector) => {
      const signed = (vector.signed ?? JSON.parse(vector.text ?? '')) as SignedProfile
      return [vector.name, profileNameProblems(signed.profile.name).length]
    })
    expect(problems).toEqual(refusedForName.map((vector) => [vector.name, 1]))
    expect(refusedForName).toHaveLength(25)
  })

  it('give the reordered page the page’s fingerprint, and the row signed again the row’s with another signature', () => {
    const block = (name: string) => caseOf(committed.blocks, name)
    expect(block('page-reordered').fingerprint).toBe(block('page').fingerprint)
    expect(block('page-reordered').text).toMatch(/^\{ "signer": \{ /)
    expect(block('signed-again').fingerprint).toBe(block('row').fingerprint)
    expect((block('signed-again').signed as { sig: string }).sig).not.toBe((block('row').signed as { sig: string }).sig)
  })

  it('give two cards of one second, the kept one second', () => {
    const pair = caseOf(committed.profiles, 'cards-same-second')
    const [first, second] = [pair.signed, pair.other] as Array<{ profile: { issued_at: string; name: string } }>
    expect(first?.profile.issued_at).toBe(second?.profile.issued_at)
    expect(first?.profile.name).not.toBe(second?.profile.name)
    expect(Buffer.from(pair.canonical_hex ?? '', 'hex').toString('utf8')).toContain(`"name":"${String(second?.profile.name)}"`)
  })

  it('sign each case refused for its shape with a good signature, so that the shape alone refuses it', () => {
    interface Signed {
      sig: string
      signer: { device: string }
      block?: unknown
      change?: unknown
      profile?: unknown
    }
    const shaped = [
      ...committed.blocks.filter((v) => v.name === 'unknown-version' || v.name.startsWith('malformed-')).map((v) => ['block', v] as const),
      ...committed.changes.filter((v) => v.expect === 'malformed' || v.expect === 'unknown-version').map((v) => ['change', v] as const),
      ...committed.profiles.filter((v) => v.expect === 'malformed' || v.expect === 'unknown-version').map((v) => ['profile', v] as const),
    ].filter(([, vector]) => vector.signed !== undefined)
    for (const [purpose, vector] of shaped) {
      const signed = vector.signed as Signed
      expect(verifyBytes(signed.signer.device, signingBytes(purpose, signed[purpose]), signed.sig), vector.name).toBe(true)
    }
    // Block cases 29 to 37, 39 to 42, two changes and 27 cards. The two with a lone surrogate are texts, since nothing can sign them.
    expect(shaped).toHaveLength(42)
  })

  it('name no member a key, a secret or a token, and hold no party’s seed', () => {
    expect(text).not.toMatch(/"[^"]*(key|secret|token)[^"]*"\s*:/i)
    for (const { seed_text: seedText } of Object.values(committed.parties)) {
      expect(text).not.toContain(createHash('sha256').update(seedText, 'utf8').digest('hex'))
    }
    expect(Object.keys(committed.parties)).toHaveLength(8)
  })
})

describe('vectorProblems', () => {
  // Each of the runner's checks, shown to fail: one change to the file, and the one problem it gives.
  it.each<[string, (copy: SignedBlockVectors) => void, RegExp]>([
    ['another verdict for the row', (c) => (caseOf(c.blocks, 'row').expect = 'removed'), /^blocks row: expects "removed", and the check answers "ok"$/],
    [
      'one character of the page’s fingerprint',
      (c) => (caseOf(c.blocks, 'page').fingerprint = broken(caseOf(c.blocks, 'page').fingerprint ?? '')),
      /^blocks page: fingerprint is /,
    ],
    ['another author', (c) => (caseOf(c.blocks, 'row').author = c.parties['cai']?.public ?? ''), /^blocks row: author is /],
    ['another signer', (c) => (caseOf(c.blocks, 'shared-version').signer = c.parties['cai']?.public ?? ''), /^blocks shared-version: signer is /],
    ['other canonical bytes', (c) => (caseOf(c.blocks, 'code').canonical_hex = '7b7d'), /^blocks code: canonical_hex is /],
    ['no fingerprint on a case that passes', (c) => delete caseOf(c.blocks, 'row').fingerprint, /^blocks row: fingerprint is undefined/],
    ['neither a document nor a text', (c) => delete caseOf(c.blocks, 'malformed-id').signed, /^blocks malformed-id: holds neither or both/],
    ['both a document and a text', (c) => (caseOf(c.blocks, 'malformed-id').text = '{}'), /^blocks malformed-id: holds neither or both/],
    ['a text no parser reads', (c) => (caseOf(c.blocks, 'malformed-surrogate').text = '{'), /^blocks malformed-surrogate: holds a `text` that is not JSON$/],
    ['no list of removals', (c) => delete (caseOf(c.blocks, 'removed-device') as { removals?: unknown }).removals, /^blocks removed-device: holds no list/],
    [
      'a removal taken away',
      (c) => (caseOf(c.blocks, 'removed-device').removals = []),
      /^blocks removed-device: expects "removed", and the check answers "ok"$/,
    ],
    [
      'the change’s bytes changed',
      (c) => (caseOf(c.changes, 'change').update_hex = '00'),
      /^changes change: expects "ok", and the check answers "bad-digest"$/,
    ],
    ['bytes that are not hex', (c) => (caseOf(c.changes, 'change-other-bytes').update_hex = 'zz'), /^changes change-other-bytes: holds an update_hex/],
    ['another author of a change', (c) => (caseOf(c.changes, 'change').author = c.parties['bea']?.public ?? ''), /^changes change: author is /],
    ['another verdict for a card', (c) => (caseOf(c.profiles, 'card-at').expect = 'ok'), /^profiles card-at: expects "ok", and the check answers "malformed"$/],
    ['a card’s fingerprint', (c) => (caseOf(c.profiles, 'card').fingerprint = '0'.repeat(64)), /^profiles card: fingerprint is /],
    [
      'the other card of two as the one kept',
      (c) => {
        const pair = caseOf(c.profiles, 'cards-same-second')
        const dropped = (pair.signed as { profile: object }).profile
        pair.fingerprint = createHash('sha256')
          .update(JSON.stringify(Object.fromEntries(Object.entries(dropped).sort())))
          .digest('hex')
      },
      /^profiles cards-same-second: keeps the other card of the two$/,
    ],
    ['a party’s public key', (c) => Object.assign(c.parties['ana'] ?? {}, { public: c.parties['bea']?.public }), /^parties ana: public is /],
    ['other signing bytes', (c) => (c.signing.signing_hex = broken(c.signing.signing_hex)), /^signing: signing_hex is /],
    ['a signing case that is no block', (c) => (c.signing.case = 'none'), /^signing: names no block case/],
    [
      'other bytes for a canonical sample',
      (c) => Object.assign(caseOf(c.canonical, 'rfc8785-3.2.2'), { expect_hex: '7b7d' }),
      /^canonical rfc8785-3.2.2: expect_hex is /,
    ],
    [
      'two values in another order',
      (c) => {
        const sorting = caseOf(c.canonical, 'rfc8785-3.2.3')
        if (sorting.check === 'order') sorting.expect_values.reverse()
      },
      /^canonical rfc8785-3.2.3: expect_values is /,
    ],
    [
      'another text for a number',
      (c) => {
        const sample = caseOf(c.canonical, 'rfc8785-appendix-b')
        if (sample.check === 'numbers') Object.assign(sample.numbers[0] ?? {}, { text: '1' })
      },
      /^canonical rfc8785-appendix-b: 0000000000000000 prints as 0/,
    ],
    [
      'an input refused that has a form',
      (c) => Object.assign(caseOf(c.canonical, 'lone-surrogate'), { input_text: '"a"' }),
      /^canonical lone-surrogate: is written as "a"/,
    ],
    [
      'a canonical case of no known check',
      (c) => Object.assign(caseOf(c.canonical, 'aleph-strings'), { check: 'x' }),
      /^canonical aleph-strings: asks an unknown check/,
    ],
    ['two cards under a refusal', (c) => (caseOf(c.profiles, 'cards-same-second').expect = 'malformed'), /^profiles cards-same-second: holds two cards/],
    [
      'a number with no JSON form, which the runner reports and does not throw on',
      (c) => {
        const sample = caseOf(c.canonical, 'rfc8785-appendix-b')
        if (sample.check === 'numbers') Object.assign(sample.numbers[0] ?? {}, { ieee_hex: '7ff0000000000000' })
      },
      /^canonical rfc8785-appendix-b: could not be worked out: Error: canonicalJson: a number is not finite\.$/,
    ],
    ['a group left empty', (c) => (c.changes = []), /^changes holds no case$/],
    ['another version of the file', (c) => Object.assign(c, { v: 2 }), /^v is not 1$/],
  ])('gives one problem for %s', (_name, edit, sentence) => {
    expect(vectorProblems(edited(edit))).toEqual([expect.stringMatching(sentence)])
  })

  it.each([null, 'vectors', [], {}])('gives problems for %j, and never an empty list', (value) => {
    expect(vectorProblems(value).length).toBeGreaterThan(0)
  })
})
