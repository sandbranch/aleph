import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { profileNameProblems, publishedBlockProblems, signedBlockProblems, signedChangeProblems, signedProfileProblems } from './published-format.js'

type Json = Record<string, unknown>

const KEY = 'a'.repeat(64)
const SIG = 'b'.repeat(128)

/** A block's body with every field the format names, and a value of each shape. */
function block(over: Json = {}): Json {
  return {
    v: 1,
    id: 'reading-list',
    author: KEY,
    content: 'Books for the ferry',
    kind: 'quote',
    children: ['book-one', 'book-two'],
    properties: [
      {
        name: 'rating',
        values: [
          { type: 'number', raw: '4.5' },
          { type: 'free', raw: 'A shelf', refBlockId: 'shelf' },
        ],
      },
    ],
    created_at: '2026-12-10T09:00:00Z',
    updated_at: '2026-12-10T09:30:00Z',
    published_at: '2026-12-23T10:15:00Z',
    ...over,
  }
}

const statement = (over: Json = {}): Json => ({ v: 1, purpose: 'device', issuer: KEY, subject: KEY, issued_at: '2026-12-01T09:00:00Z', sig: SIG, ...over })
const signer = (over: Json = {}): Json => ({ device: KEY, statement: statement(), ...over })
const grant = (over: Json = {}): Json => ({ v: 1, purpose: 'publish-grant', issuer: KEY, subject: KEY, issued_at: '2026-12-01T09:00:00Z', sig: SIG, ...over })
const signedBlock = (over: Json = {}): Json => ({ block: block(), sig: SIG, signer: signer(), grant: grant(), ...over })
const change = (over: Json = {}): Json => ({ v: 1, room: 'trip-plan-0123', author: KEY, digest: 'c'.repeat(64), ...over })
const signedChange = (over: Json = {}): Json => ({ change: change(), sig: SIG, signer: signer(), ...over })

/** A copy of `object` with one member gone. */
const without = (object: Json, name: string): Json => Object.fromEntries(Object.entries(object).filter(([key]) => key !== name))

/** The field each sentence names, which is its first word. */
const fields = (problems: string[]): string[] => problems.map((problem) => problem.split(' ')[0] ?? '')
const blockFields = (over: Json): string[] => fields(publishedBlockProblems(block(over)))

/** A block with one field of one property holding one value. */
const withValue = (value: unknown): Json => ({ properties: [{ name: 'rating', values: [value] }] })

describe('publishedBlockProblems', () => {
  it('passes a well-formed block', () => {
    expect(publishedBlockProblems(block())).toEqual([])
  })

  it('passes a block with none of the optional fields', () => {
    expect(publishedBlockProblems(without(without(without(block(), 'kind'), 'children'), 'properties'))).toEqual([])
  })

  it.each([null, 'a block', [block()], 7])('gives one problem for %j, and does not throw', (value) => {
    expect(publishedBlockProblems(value)).toHaveLength(1)
  })

  it.each([2, 0, '1'])('refuses v %j, which is not the integer 1', (v) => {
    expect(blockFields({ v })).toContain('v')
  })

  it('refuses a block with no v', () => {
    expect(fields(publishedBlockProblems(without(block(), 'v')))).toEqual(['v'])
  })

  it.each(['two words', '', 'x'.repeat(129), 'a/b', 'id\n', 12])('refuses the id %j', (id) => {
    expect(blockFields({ id })).toContain('id')
  })

  it.each(['x', 'x'.repeat(128), 'Az09._:-', '20261223T101500.123456'])('passes the id %j', (id) => {
    expect(blockFields({ id })).toEqual([])
  })

  it.each(['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), `${KEY}\n`])('refuses the author %j', (author) => {
    expect(blockFields({ author })).toEqual(['author'])
  })

  it.each(['id', 'author', 'content'])('refuses a block with no %s', (name) => {
    expect(fields(publishedBlockProblems(without(block(), name)))).toEqual([name])
  })

  it.each([['a', 'list'], { text: 'a' }, false])('refuses content %j, which is not a string', (content) => {
    expect(blockFields({ content })).toEqual(['content'])
  })

  it('passes empty content', () => {
    expect(blockFields({ content: '' })).toEqual([])
  })

  it.each(['', 'Code', '1st', 'two words', `k${'x'.repeat(32)}`])('refuses the kind %j', (kind) => {
    expect(blockFields({ kind })).toEqual(['kind'])
  })

  it.each(['code', `k${'x'.repeat(31)}`, 'a-kind-2'])('passes the kind %j', (kind) => {
    expect(blockFields({ kind })).toEqual([])
  })

  it('refuses children that are not a list', () => {
    expect(blockFields({ children: 'book-one' })).toEqual(['children'])
  })

  it('refuses an empty list of children', () => {
    expect(blockFields({ children: [] })).toEqual(['children'])
  })

  it.each(['two words', '', 5, null])('refuses the child %j, which is no id', (child) => {
    expect(blockFields({ children: ['book-one', child] })).toContain('children[1]')
  })

  it('refuses a child listed twice', () => {
    expect(blockFields({ children: ['book-one', 'book-two', 'book-one'] })).toEqual(['children[2]'])
  })

  it('refuses a list of children with a hole in it', () => {
    const children = ['book-one', 'book-two']
    children.length = 3
    expect(blockFields({ children })).toEqual(['children[2]'])
  })

  it('refuses properties that are not a list', () => {
    expect(blockFields({ properties: { rating: '4' } })).toEqual(['properties'])
  })

  it('refuses an empty list of properties', () => {
    expect(blockFields({ properties: [] })).toEqual(['properties'])
  })

  it.each([null, 'rating', []])('refuses the property %j, which is not an object', (property) => {
    expect(blockFields({ properties: [property] })).toEqual(['properties[0]'])
  })

  it.each([undefined, '', 4, null])('refuses a property named %j', (name) => {
    expect(blockFields({ properties: [{ name, values: [{ type: 'free', raw: 'a' }] }] })).toEqual(['properties[0].name'])
  })

  it.each([undefined, null, 'a', { type: 'free', raw: 'a' }])('refuses values %j, which are not a list', (values) => {
    expect(blockFields({ properties: [{ name: 'rating', values }] })).toEqual(['properties[0].values'])
  })

  it('refuses a property with an empty list of values', () => {
    expect(blockFields({ properties: [{ name: 'rating', values: [] }] })).toEqual(['properties[0].values'])
  })

  it.each([null, '4.5', []])('refuses the value %j, which is not an object', (value) => {
    expect(blockFields(withValue(value))).toEqual(['properties[0].values[0]'])
  })

  it.each([undefined, '', 'Number', 'x'.repeat(33), null])('refuses a value of type %j', (type) => {
    expect(blockFields(withValue({ type, raw: '1' }))).toEqual(['properties[0].values[0].type'])
  })

  it('passes a value of a type this version does not know, with a raw it cannot read', () => {
    expect(blockFields(withValue({ type: 'colour', raw: 'not a colour' }))).toEqual([])
  })

  it.each([undefined, 4, null])('refuses a value whose raw is %j', (raw) => {
    expect(blockFields(withValue({ type: 'number', raw }))).toEqual(['properties[0].values[0].raw'])
  })

  it.each(['two words', '', null, 3])('refuses a value whose refBlockId is %j', (refBlockId) => {
    expect(blockFields(withValue({ type: 'free', raw: 'a', refBlockId }))).toEqual(['properties[0].values[0].refBlockId'])
  })

  it.each(['created_at', 'updated_at', 'published_at'])('refuses a block with no %s', (name) => {
    expect(fields(publishedBlockProblems(without(block(), name)))).toEqual([name])
  })

  const WRONG_FORM = [
    '2026-12-23T10:15:00.000Z',
    '2026-12-23T10:15:00+00:00',
    '2026-12-23T10:15:00',
    '2026-12-23T10:15Z',
    '2026-12-23 10:15:00Z',
    '2026-12-23',
    '+002026-12-23T10:15:00Z',
    // A year past 9999 and one before 0 come back unchanged from `Date`, so the pattern alone refuses them.
    '+010000-01-01T00:00:00Z',
    '-000001-01-01T00:00:00Z',
  ]

  describe.each(['created_at', 'updated_at', 'published_at'])('%s', (name) => {
    it.each(WRONG_FORM)('refuses the form %j', (time) => {
      expect(blockFields({ [name]: time })).toEqual([name])
    })

    it.each(['2026-02-30T10:00:00Z', '2027-02-29T10:00:00Z', '2026-13-01T10:00:00Z', '2026-12-23T24:00:00Z', '2026-12-23T10:60:00Z'])(
      'refuses %j, which no calendar holds',
      (time) => {
        expect(blockFields({ [name]: time })).toEqual([name])
      },
    )

    it('passes the 29th of February of a leap year', () => {
      expect(blockFields({ [name]: '2028-02-29T23:59:59Z' })).toEqual([])
    })
  })

  it.each(['v', 'id', 'author', 'content', 'kind', 'children', 'properties', 'created_at', 'updated_at', 'published_at'])('refuses a %s of null', (name) => {
    expect(blockFields({ [name]: null })).toContain(name)
  })

  it.each([0.5, -1, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY])('refuses the number %j in a field it does not know', (number) => {
    expect(blockFields({ mood: number })).toEqual(['mood'])
  })

  it.each([0, 7, Number.MAX_SAFE_INTEGER])('passes the number %j in a field it does not know', (number) => {
    expect(blockFields({ mood: number })).toEqual([])
  })

  it('refuses a fraction however deep it sits', () => {
    expect(blockFields({ mood: { days: [1, { share: 0.5 }] } })).toEqual(['mood.days[1].share'])
  })

  it('refuses a fraction in a member of a value it does not know', () => {
    expect(blockFields(withValue({ type: 'number', raw: '1', weight: 1.5 }))).toEqual(['properties[0].values[0].weight'])
  })

  it('walks a value nested a hundred thousand deep without throwing', () => {
    let deep: unknown = 0.5
    for (let i = 0; i < 100_000; i++) deep = [deep]
    expect(publishedBlockProblems(block({ mood: deep }))).toHaveLength(1)
  })

  it('lets a field it does not know through, in the body, a property and a value', () => {
    const properties = [{ name: 'rating', note: 'new', values: [{ type: 'free', raw: 'a', weight: 2 }] }]
    expect(publishedBlockProblems(block({ mood: 'calm', extra: { nested: [true, null, 'a'] }, properties }))).toEqual([])
  })
})

describe('signedBlockProblems', () => {
  it('passes a well-formed signed block, with a grant and without one', () => {
    expect(signedBlockProblems(signedBlock())).toEqual([])
    expect(signedBlockProblems(without(signedBlock(), 'grant'))).toEqual([])
  })

  it.each([null, 'a signed block', [signedBlock()], 7])('gives one problem for %j, and does not throw', (value) => {
    expect(signedBlockProblems(value)).toHaveLength(1)
  })

  it.each([undefined, null, 'a block', []])('refuses the block %j', (body) => {
    expect(fields(signedBlockProblems(signedBlock({ block: body })))).toEqual(['block'])
  })

  it('holds the block to the rules of a body, and names its field', () => {
    const body = block({ id: 'two words', published_at: '2026-12-23', mood: 0.5 })
    expect(fields(signedBlockProblems(signedBlock({ block: body })))).toEqual(['block.id', 'block.published_at', 'block.mood'])
  })

  it.each([undefined, null, 'B'.repeat(128), 'b'.repeat(127), 'b'.repeat(129), `${SIG}\n`])('refuses the sig %j', (sig) => {
    expect(fields(signedBlockProblems(signedBlock({ sig })))).toEqual(['sig'])
  })

  it.each([undefined, null, 'ana', []])('refuses the signer %j', (value) => {
    expect(fields(signedBlockProblems(signedBlock({ signer: value })))).toEqual(['signer'])
  })

  it.each([undefined, null, 'A'.repeat(64), 'a'.repeat(63)])('refuses the signer device %j', (device) => {
    expect(fields(signedBlockProblems(signedBlock({ signer: signer({ device }) })))).toEqual(['signer.device'])
  })

  it.each([undefined, null, 'a statement', []])('refuses the signer statement %j', (statement) => {
    expect(fields(signedBlockProblems(signedBlock({ signer: signer({ statement }) })))).toEqual(['signer.statement'])
  })

  it.each([null, 'a grant', [], 1])('refuses the grant %j', (grant) => {
    expect(fields(signedBlockProblems(signedBlock({ grant })))).toEqual(['grant'])
  })

  it.each<[string, unknown]>([
    ['v', 2],
    ['purpose', null],
    ['issuer', 'ana'],
    ['subject', undefined],
    ['issued_at', '2026-02-30T10:00:00Z'],
    ['sig', 'b'.repeat(127)],
  ])('refuses a grant whose %s is %j, in a block and in a card', (name, value) => {
    const misshapen = grant({ [name]: value })
    const card = { profile: { v: 1, author: KEY, issued_at: '2026-12-23T10:15:00Z' }, sig: SIG, signer: signer(), grant: misshapen }
    expect(fields(signedBlockProblems(signedBlock({ grant: misshapen })))).toEqual([`grant.${name}`])
    expect(fields(signedProfileProblems(card))).toEqual([`grant.${name}`])
  })

  it('leaves which purpose a statement and a grant are of to the identity package', () => {
    const removal = statement({ purpose: 'device-removal' })
    expect(signedBlockProblems(signedBlock({ signer: signer({ statement: removal }), grant: grant({ purpose: 'device' }) }))).toEqual([])
  })

  it('lets a member it does not know through beside the body', () => {
    expect(signedBlockProblems(signedBlock({ note: 'new' }))).toEqual([])
  })
})

describe('signedChangeProblems', () => {
  const changeFields = (over: Json): string[] => fields(signedChangeProblems(signedChange({ change: change(over) })))

  it('passes a well-formed signed change', () => {
    expect(signedChangeProblems(signedChange())).toEqual([])
  })

  it.each([null, 'a change', [signedChange()], 7])('gives one problem for %j, and does not throw', (value) => {
    expect(signedChangeProblems(value)).toHaveLength(1)
  })

  it.each([undefined, null, 'bytes', []])('refuses the change %j', (body) => {
    expect(fields(signedChangeProblems(signedChange({ change: body })))).toEqual(['change'])
  })

  it.each([undefined, null, 2, '1'])('refuses a change of v %j', (v) => {
    expect(changeFields({ v })).toEqual(['change.v'])
  })

  it.each([undefined, null, '', 'trip/plan', 'trip plan', 'trip_plan', 'r'.repeat(81), 'room\n'])('refuses the room %j', (room) => {
    expect(changeFields({ room })).toEqual(['change.room'])
  })

  it.each(['r', 'r'.repeat(80), 'Trip-Plan-09'])('passes the room %j', (room) => {
    expect(changeFields({ room })).toEqual([])
  })

  it.each(['author', 'digest'])('refuses a %s that is not 64 lowercase hex characters', (name) => {
    for (const value of [undefined, null, 'A'.repeat(64), 'a'.repeat(63)]) expect(changeFields({ [name]: value })).toEqual([`change.${name}`])
  })

  it.each([0.5, -1, Number.MAX_SAFE_INTEGER + 1])('refuses the number %j in a field of a change it does not know', (number) => {
    expect(changeFields({ size: number })).toEqual(['change.size'])
  })

  it('lets a field it does not know through', () => {
    expect(changeFields({ size: 89, kind: 'loro' })).toEqual([])
  })

  it.each([undefined, 'b'.repeat(127)])('refuses the sig %j', (sig) => {
    expect(fields(signedChangeProblems(signedChange({ sig })))).toEqual(['sig'])
  })

  it('holds the signer to the rules a block has', () => {
    const problems = (value: unknown) => fields(signedChangeProblems(signedChange({ signer: value })))
    expect(problems(undefined)).toEqual(['signer'])
    expect(problems(signer({ device: 'a' }))).toEqual(['signer.device'])
    expect(problems(signer({ statement: null }))).toEqual(['signer.statement'])
  })
})

describe('a value that refers to itself', () => {
  it('gives publishedBlockProblems one problem naming where it was met, and returns', () => {
    const mood: Json = {}
    mood['again'] = mood
    expect(publishedBlockProblems(block({ mood }))).toEqual(['mood.again refers to itself'])
  })

  it('gives signedBlockProblems one problem for a list that leads back to the body', () => {
    const body = block()
    body['extra'] = [body]
    expect(signedBlockProblems(signedBlock({ block: body }))).toEqual(['block.extra[0] refers to itself'])
  })

  it('gives signedChangeProblems one problem, however many ways lead back', () => {
    const body = change()
    body['first'] = body
    body['second'] = body
    expect(signedChangeProblems(signedChange({ change: body }))).toEqual([expect.stringMatching(/^change\.(first|second) refers to itself$/)])
  })

  it('passes a value that two branches share, which leads back to nothing', () => {
    const shared = { days: [1, 2] }
    const value = { type: 'free', raw: 'a', weight: shared }
    const properties = [
      { name: 'one', values: [value, value] },
      { name: 'two', values: [value] },
    ]
    expect(publishedBlockProblems(block({ properties, one: shared, two: shared, three: [shared, shared] }))).toEqual([])
    expect(signedChangeProblems(signedChange({ change: change({ one: shared, two: shared }) }))).toEqual([])
  })
})

/** A flag as an emoji tag sequence: the black flag, a tag character for each letter or digit of `code`, and the cancel tag. */
const flag = (code: string): string => `\u{1F3F4}${Array.from(code, (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}\u{E007F}`

describe('text that is not well formed', () => {
  const HIGH = '\ud800'
  const LOW = '\udc00'
  const value = (raw: string): Json => ({ properties: [{ name: 'one', values: [{ type: 'free', raw }] }] })
  const profile = (over: Json): Json => ({ v: 1, author: KEY, issued_at: '2026-12-23T10:15:00Z', ...over })
  const signedProfile = (over: Json): Json => ({ profile: profile(over), sig: SIG, signer: signer() })

  it.each([
    ['a lone high surrogate', HIGH],
    ['a lone low surrogate', LOW],
  ])('gives one problem for %s in a block, wherever it sits', (_name, half) => {
    const text = `a${half}b`
    expect(publishedBlockProblems(block({ content: text }))).toEqual(['content is not well-formed text'])
    expect(publishedBlockProblems(block(value(text)))).toEqual(['properties[0].values[0].raw is not well-formed text'])
    expect(publishedBlockProblems(block({ [text]: 1 }))).toEqual(['the block holds a member name that is not well-formed text'])
    expect(signedBlockProblems(signedBlock({ block: block({ content: text }) }))).toEqual(['block.content is not well-formed text'])
    expect(signedBlockProblems(signedBlock({ block: block(value(text)) }))).toEqual(['block.properties[0].values[0].raw is not well-formed text'])
    expect(signedBlockProblems(signedBlock({ block: block({ mood: { [text]: 1 } }) }))).toEqual(['block.mood holds a member name that is not well-formed text'])
  })

  it.each([
    ['a lone high surrogate', HIGH],
    ['a lone low surrogate', LOW],
  ])('gives one problem for %s in a change and in a card', (_name, half) => {
    const text = `a${half}b`
    expect(signedChangeProblems(signedChange({ change: change({ content: text }) }))).toEqual(['change.content is not well-formed text'])
    expect(signedChangeProblems(signedChange({ change: change(value(text)) }))).toEqual(['change.properties[0].values[0].raw is not well-formed text'])
    expect(signedChangeProblems(signedChange({ change: change({ [text]: 1 }) }))).toEqual(['change holds a member name that is not well-formed text'])
    expect(signedProfileProblems(signedProfile({ content: text }))).toEqual(['profile.content is not well-formed text'])
    expect(signedProfileProblems(signedProfile(value(text)))).toEqual(['profile.properties[0].values[0].raw is not well-formed text'])
    expect(signedProfileProblems(signedProfile({ [text]: 1 }))).toEqual(['profile holds a member name that is not well-formed text'])
  })

  it('lets a whole character outside the basic plane through, in a string and in a member name', () => {
    const wave = '\u{1F30A}'
    const over = { content: wave, [wave]: wave, ...value(wave) }
    expect(publishedBlockProblems(block(over))).toEqual([])
    expect(signedBlockProblems(signedBlock({ block: block(over) }))).toEqual([])
    expect(signedChangeProblems(signedChange({ change: change(over) }))).toEqual([])
    expect(signedProfileProblems(signedProfile(over))).toEqual([])
  })

  it('refuses the vectors’ case of a surrogate with no partner', () => {
    const vectors = JSON.parse(readFileSync(new URL('../fixtures/signed-block-vectors.json', import.meta.url), 'utf8')) as {
      blocks: Array<{ name: string; text?: string }>
    }
    const text = vectors.blocks.find((found) => found.name === 'malformed-surrogate')?.text
    expect(signedBlockProblems(JSON.parse(text ?? 'null'))).toEqual(['block.content is not well-formed text'])
  })
})

describe('profileNameProblems', () => {
  // Each sentence the name's rules give, so a test can say which rule refused a name, and that no other did.
  const RULE = {
    type: 'name is not a string',
    length: 'name is not 1 to 64 characters',
    nfc: "name is not in Unicode's NFC form, which the app writes",
    surrogate: 'name holds half of a surrogate pair, which is not well-formed text',
    unassigned: 'name holds a character that Unicode 17.0 leaves unassigned',
    privateUse: 'name holds a private-use character, which each font draws its own way',
    hidden: 'name holds a control or format character, or a line or paragraph separator',
    joiner: 'name holds a zero-width joiner or non-joiner that is not between two visible characters',
    blank: 'name holds a character that shows as nothing',
    edge: 'name starts or ends with white space',
    twice: 'name holds two white-space characters in a row',
    at: 'name holds an @, which would make it look like a handle',
  }

  it.each([
    ['a plain name', 'Ana Lima'],
    ['a name with an emoji outside the basic plane', 'Ana 🌊'],
    ['a name in a right-to-left script', 'דנה כהן'],
    ['a name in Arabic', 'ليلى حداد'],
    ['one character', 'A'],
    ['64 letters', 'a'.repeat(64)],
    // 64 code points that are 128 UTF-16 units: the count is in code points, as a person sees them.
    ['64 emoji', '🌊'.repeat(64)],
    ['a name with one no-break space between words', 'Ana\u00a0Lima'],
    // A zero-width joiner between two emoji, after a variation selector too, and a non-joiner inside a Persian word.
    ['a name with a joined emoji', 'Ana \u{1F469}\u200d\u{1F4BB}'],
    ['a name with a joined flag', 'Ana \u{1F3F3}\ufe0f\u200d\u{1F308}'],
    ['a Persian word with a zero-width non-joiner', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'],
    ['a joiner between two letters', 'Ana\u200dLima'],
    // A variation selector directly after what it changes: an emoji, and an ideograph from a Japanese name.
    ['a red heart, which is a heart and a variation selector', '\u2764\ufe0f'],
    ['a name with a red heart', 'Ana \u2764\ufe0f'],
    ['an ideograph with a supplementary variation selector', '\u845b\u{E0100}'],
    // The three flags that are written with tag characters, alone and inside a name.
    ['the flag of England', flag('gbeng')],
    ['the flag of Scotland', flag('gbsct')],
    ['the flag of Wales', flag('gbwls')],
    ['a name with the flag of England', `Ana ${flag('gbeng')} Lima`],
    ['a name with the flag of Scotland', `Ana ${flag('gbsct')}`],
    ['a name with the flag of Wales', `${flag('gbwls')} Ana`],
  ])('passes %s', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([])
  })

  it.each([undefined, null, 7, ['Ana'], { name: 'Ana' }])('refuses %j, which is not a string, with one problem', (name) => {
    expect(profileNameProblems(name)).toEqual([RULE.type])
  })

  it('refuses an empty name', () => {
    expect(profileNameProblems('')).toEqual([RULE.length])
  })

  it('refuses 65 code points, however few UTF-16 units or bytes they take', () => {
    expect(profileNameProblems('a'.repeat(65))).toEqual([RULE.length])
    expect(profileNameProblems('🌊'.repeat(65))).toEqual([RULE.length])
  })

  it('refuses "José" written in NFD, and passes it written in NFC', () => {
    const nfd = 'Jose\u0301'
    expect(profileNameProblems(nfd)).toEqual([RULE.nfc])
    expect(profileNameProblems(nfd.normalize('NFC'))).toEqual([])
  })

  it.each([
    ['a direction override (U+202E)', 'Ana\u202eLima'],
    ['a right-to-left mark (U+200F)', 'Ana\u200fLima'],
    ['a zero-width space (U+200B)', 'Ana\u200bLima'],
    ['a byte-order mark (U+FEFF)', 'Ana\ufeffLima'],
    ['a soft hyphen (U+00AD)', 'Ana\u00adLima'],
    ['a line break', 'Ana\nLima'],
    ['a tab', 'Ana\tLima'],
    ['a NUL', 'Ana\u0000Lima'],
    ['a delete (U+007F)', 'Ana\u007fLima'],
    ['a line separator (U+2028)', 'Ana\u2028Lima'],
    ['a paragraph separator (U+2029)', 'Ana\u2029Lima'],
    ['a tag character with no black flag before it', 'Ana\u{E0067}'],
    ['a flag with no cancel tag', `Ana ${flag('gbwls').replace('\u{E007F}', '')}`],
    ['a cancel tag alone', 'Ana\u{E007F}'],
    ['a black flag and a cancel tag with no tag between them', `Ana ${flag('')}`],
    ['a tag sequence after another character than the black flag', flag('gbwls').replace('\u{1F3F4}', 'A')],
    ['a tag for a capital letter (U+E0041)', flag('A')],
    ['the tags of a flag that is not one of the three', flag('usca')],
    ['a tag sequence with digits', flag('fr75')],
    ['one of the three with a tag too many', flag('gbengx')],
    ['one of the three with a tag missing', flag('gben')],
    ['a flag of the three beside one that is not', `${flag('gbeng')}${flag('usca')}`],
  ])('refuses %s, which a reader could not see', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.hidden])
  })

  it.each([
    ['a joiner at the start', '\u200dAna'],
    ['a non-joiner at the start', '\u200cAna'],
    ['a joiner at the end', 'Ana\u200d'],
    ['a non-joiner at the end', 'Ana\u200c'],
    ['a name that is one joiner', '\u200d'],
    ['two joiners in a row', 'Ana\u200d\u200dLima'],
    ['a joiner and a non-joiner in a row', 'Ana\u200c\u200dLima'],
    ['a joiner after a space', 'Ana \u200dLima'],
    ['a joiner before a space', 'Ana\u200d Lima'],
    ['a non-joiner beside a no-break space', 'Ana\u200c\u00a0Lima'],
  ])('refuses %s', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.joiner])
  })

  it.each([
    ['a zero-width space', 'Ana\u200b\u200dLima'],
    ['a line separator', 'Ana\u200d\u2028Lima'],
  ])('refuses a joiner beside %s, for both', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.hidden, RULE.joiner])
  })

  it.each([
    ['only a Hangul filler (U+3164)', '\u3164'],
    ['only a Hangul choseong filler (U+115F)', '\u115f'],
    ['only a halfwidth Hangul filler (U+FFA0)', '\uffa0'],
    ['only a blank braille pattern (U+2800)', '\u2800'],
    ['only a combining grapheme joiner (U+034F)', '\u034f'],
    ['only a variation selector (U+FE0F)', '\ufe0f'],
    ['a letter and two Hangul fillers', 'A\u3164\u3164'],
    ['a blank braille pattern between two words', 'Ana\u2800Lima'],
    ['a variation selector at the start', '\ufe0fAna'],
    ['a supplementary variation selector at the start', '\u{E0100}Ana'],
    ['two variation selectors in a row', 'Ana \u2764\ufe0f\ufe0f'],
    ['a variation selector after a space', 'Ana \ufe0fLima'],
    ['a variation selector after a joiner', 'Ana\u200d\ufe0fLima'],
    ['a variation selector after a flag\u2019s cancel tag', `${flag('gbwls')}\ufe0f`],
    ['only a Khitan filler (U+16FE4)', '\u{16FE4}'],
    ['a Khitan filler inside a name', 'Ana\u{16FE4}Lima'],
    ['only a musical null notehead (U+1D159)', '\u{1D159}'],
    ['a musical null notehead inside a name', 'Ana \u{1D159} Lima'],
  ])('refuses %s, which shows as nothing', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.blank])
  })

  it.each([
    ['a high surrogate with no low one', 'Ana \ud83c'],
    ['a low surrogate with no high one', '\udf0a Ana'],
    ['the two halves the wrong way round', 'Ana \udf0a\ud83c'],
  ])('refuses %s', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.surrogate])
  })

  it.each([
    ['a code point no version has assigned (U+0378)', 'Ana \u0378'],
    ['a noncharacter (U+FFFE)', 'Ana\ufffe'],
    ['a code point after the last character of a block (U+1FAFF)', 'Ana \u{1FAFF}'],
    // Unicode 18.0 assigns these, so an engine that carries it knows them, and every reader still refuses them.
    ['an emoji new in Unicode 18.0 (U+1FA8B)', 'Ana \u{1FA8B}'],
    ['a letter new in Unicode 18.0 (U+0558), alone', '\u0558'],
  ])('refuses %s, which Unicode 17.0 leaves unassigned', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.unassigned])
  })

  it.each([
    ['only the first private-use character (U+E000)', '\ue000'],
    ['the last one of the basic plane (U+F8FF) inside a name', 'Ana\uf8ffLima'],
    ['the first one of plane 15 (U+F0000)', 'Ana \u{F0000}'],
    ['the last one of plane 16 (U+10FFFD)', '\u{10FFFD} Ana'],
  ])('refuses %s, which each font draws its own way', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.privateUse])
  })

  it.each([
    ['a leading space', ' Ana Lima'],
    ['a trailing space', 'Ana Lima '],
    ['a leading no-break space', '\u00a0Ana'],
    ['a trailing ideographic space', 'Ana\u3000'],
    ['a name that is one space', ' '],
  ])('refuses %s', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.edge])
  })

  it.each([
    ['two spaces in a row', 'Ana  Lima'],
    ['a space and a no-break space in a row', 'Ana \u00a0Lima'],
    ['two em spaces in a row', 'Ana\u2003\u2003Lima'],
  ])('refuses %s', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.twice])
  })

  it.each(['ana@aleph.example', '@ana', 'Ana @ home'])('refuses %j, which holds an @', (name) => {
    expect(profileNameProblems(name)).toEqual([RULE.at])
  })

  it.each([
    ['the fullwidth @ (U+FF20)', 'Ana\uff20aleph.example'],
    ['the small @ (U+FE6B)', '\ufe6bana'],
  ])('refuses %s, which looks like an @', (_name, name) => {
    expect(profileNameProblems(name)).toEqual([RULE.at])
  })

  it('gives a sentence for every rule a name breaks', () => {
    expect(profileNameProblems(` Jose\u0301  @${'a'.repeat(60)}\ud800\u0378\u200b\u200d`)).toEqual([
      RULE.length,
      RULE.nfc,
      RULE.surrogate,
      RULE.unassigned,
      RULE.hidden,
      RULE.joiner,
      RULE.edge,
      RULE.twice,
      RULE.at,
    ])
  })
})

describe('signedProfileProblems', () => {
  const profile = (over: Json = {}): Json => ({ v: 1, author: KEY, name: 'Ana Lima', issued_at: '2026-12-23T10:15:00Z', ...over })
  const signedProfile = (over: Json = {}): Json => ({ profile: profile(), sig: SIG, signer: signer(), grant: grant(), ...over })
  const profileFields = (over: Json): string[] => fields(signedProfileProblems(signedProfile({ profile: profile(over) })))

  it('passes a well-formed card, with a grant and without one, and with no name', () => {
    expect(signedProfileProblems(signedProfile())).toEqual([])
    expect(signedProfileProblems(without(signedProfile(), 'grant'))).toEqual([])
    expect(signedProfileProblems(signedProfile({ profile: without(profile(), 'name') }))).toEqual([])
  })

  it.each([null, 'a card', [signedProfile()], 7])('gives one problem for %j, and does not throw', (value) => {
    expect(signedProfileProblems(value)).toHaveLength(1)
  })

  it.each([undefined, null, 'Ana Lima', []])('refuses the profile %j', (body) => {
    expect(fields(signedProfileProblems(signedProfile({ profile: body })))).toEqual(['profile'])
  })

  it.each([undefined, null, 2, 0, '1'])('refuses a card of v %j', (v) => {
    expect(profileFields({ v })).toEqual(['profile.v'])
  })

  it.each([undefined, null, 'A'.repeat(64), 'a'.repeat(63), 'ana'])('refuses the author %j', (author) => {
    expect(profileFields({ author })).toEqual(['profile.author'])
  })

  it.each([null, '', 'ana@aleph.example', 'Ana\u202eLima', ' Ana', 'Jose\u0301', 4])('holds the name %j to the name’s rules, and names the field', (name) => {
    expect(profileFields({ name })).toEqual(['profile.name'])
  })

  it.each([undefined, null, '2026-12-23', '2026-12-23T10:15:00.000Z', '2026-02-30T10:00:00Z'])('refuses the issued_at %j', (time) => {
    expect(profileFields({ issued_at: time })).toEqual(['profile.issued_at'])
  })

  it.each([0.5, -1, Number.MAX_SAFE_INTEGER + 1])('refuses the number %j in a field of a card it does not know', (number) => {
    expect(profileFields({ mood: number })).toEqual(['profile.mood'])
  })

  it('lets a field it does not know through', () => {
    expect(profileFields({ pronouns: 'she/her', order: 2 })).toEqual([])
  })

  it('holds the sig, the signer and the grant to the rules a block has', () => {
    const problems = (over: Json) => fields(signedProfileProblems(signedProfile(over)))
    expect(problems({ sig: 'b'.repeat(127) })).toEqual(['sig'])
    expect(problems({ signer: undefined })).toEqual(['signer'])
    expect(problems({ signer: signer({ device: 'a' }) })).toEqual(['signer.device'])
    expect(problems({ signer: signer({ statement: null }) })).toEqual(['signer.statement'])
    expect(problems({ grant: null })).toEqual(['grant'])
  })

  it('gives one problem for a card that refers to itself', () => {
    const body = profile()
    body['again'] = body
    expect(signedProfileProblems(signedProfile({ profile: body }))).toEqual(['profile.again refers to itself'])
  })
})

describe('the ids . and ..', () => {
  const says = (at: string, id: string): string[] => [`${at} is "${id}", which a URL reads as a step in its path`]

  it.each(['.', '..'])('%j is no block’s id, child or refBlockId', (id) => {
    expect(publishedBlockProblems(block({ id }))).toEqual(says('id', id))
    expect(publishedBlockProblems(block({ children: [id] }))).toEqual(says('children[0]', id))
    const properties = [{ name: 'Where', values: [{ type: 'node', raw: 'Harbour', refBlockId: id }] }]
    expect(signedBlockProblems(signedBlock({ block: block({ properties }) }))).toEqual(says('block.properties[0].values[0].refBlockId', id))
  })

  it.each(['...', '.a', 'a.', 'a..b', '-', ':'])('%j is still an id', (id) => {
    expect(publishedBlockProblems(block({ id, children: [`${id}x`] }))).toEqual([])
  })
})

describe('a member named __proto__', () => {
  // An object literal would set the prototype, so the member is parsed, as it arrives.
  const held = JSON.parse('{ "__proto__": 1 }') as Json
  const says = (at: string): string[] => [`${at} holds a member named __proto__, which a reader would lose`]

  it('is refused in a block’s body, at any depth', () => {
    expect(publishedBlockProblems(block(held))).toEqual(says('the block'))
    expect(signedBlockProblems(signedBlock({ block: block({ mood: [{ inner: held }] }) }))).toEqual(says('block.mood[0].inner'))
  })

  it('is refused in a change’s body and in a card’s', () => {
    expect(signedChangeProblems(signedChange({ change: change({ mood: held }) }))).toEqual(says('change.mood'))
    const card = { profile: { v: 1, author: KEY, issued_at: '2026-12-23T10:15:00Z', mood: held }, sig: SIG, signer: signer() }
    expect(signedProfileProblems(card)).toEqual(says('profile.mood'))
  })

  // Each place a member of a signed value can sit outside its body.
  const places: Array<[string, (value: Json) => Json]> = [
    ['outer', (value) => ({ ...value, ...held })],
    ['signer', (value) => ({ ...value, signer: { ...(value['signer'] as Json), ...held } })],
    ['signer.statement', (value) => ({ ...value, signer: signer({ statement: statement(held) }) })],
    ['grant', (value) => ({ ...value, grant: { ...((value['grant'] ?? {}) as Json), ...held } })],
  ]
  const card = { profile: { v: 1, author: KEY, issued_at: '2026-12-23T10:15:00Z' }, sig: SIG, signer: signer() }

  it.each(places)('is refused at %s of a signed block', (place, holding) => {
    const value = holding(signedBlock({ grant: grant() }))
    expect(signedBlockProblems(value)).toEqual(says(place === 'outer' ? 'the signed block' : place))
  })

  it.each(places)('is refused at %s of a card', (place, holding) => {
    const value = holding({ ...card, grant: grant() })
    expect(signedProfileProblems(value)).toEqual(says(place === 'outer' ? 'the signed profile' : place))
  })

  it.each(places)('is refused at %s of a change, which reads no grant', (place, holding) => {
    expect(signedChangeProblems(holding(signedChange()))).toEqual(says(place === 'outer' ? 'the signed change' : place))
  })
})

describe('a signer’s statement', () => {
  const card = { profile: { v: 1, author: KEY, issued_at: '2026-12-23T10:15:00Z' }, sig: SIG, signer: signer() }
  const documents: Array<[string, (value: unknown) => string[], Json]> = [
    ['block', signedBlockProblems, signedBlock()],
    ['card', signedProfileProblems, card],
    ['change', signedChangeProblems, signedChange()],
  ]
  const half = '\ud800'

  it.each(documents)('has a statement’s shape in a signed %s', (_name, check, value) => {
    const holding = (over: Json) => check({ ...value, signer: signer({ statement: statement(over) }) })
    for (const field of ['v', 'purpose', 'issuer', 'subject', 'issued_at', 'sig']) {
      expect(fields(holding({ [field]: null }))).toEqual([`signer.statement.${field}`])
    }
    expect(fields(holding({ later: [{ weight: 0.5 }] }))).toEqual(['signer.statement.later[0].weight'])
    expect(holding({ later: half })).toEqual(['signer.statement.later is not well-formed text'])
    expect(holding({ [half]: 1 })).toEqual(['signer.statement holds a member name that is not well-formed text'])
    expect(holding({ later: { days: [0, 7], none: null } })).toEqual([])
  })
})
