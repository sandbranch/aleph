import {
  BLOCK_PURPOSE,
  BLOCK_VERSION,
  CHANGE_PURPOSE,
  PROFILE_PURPOSE,
  SIGNING_PREFIX,
  type ChangeBody,
  type DeviceRemoval,
  type ProfileBody,
  type PublishedBlock,
  type SignedBlock,
  type SignedProfile,
  type SignerProof,
} from '@aleph/shared'
import { canonicalJson } from './canonical-json.js'
import { signChange } from './change.js'
import { signBytes } from './keys.js'
import { makeProfile, signProfile } from './profile.js'
import { signingBytes } from './shapes.js'
import { publishedBlock, signBlock } from './signed-block.js'
import { makeDeviceStatement, makePublishGrant, signAs } from './statements.js'
import type { BlockVector, CanonicalVector, ChangeVector, ProfileVector, SignedBlockVectors } from './vector-check.js'
import {
  answerOf,
  asItStands,
  at,
  broken,
  desktop,
  DESKTOP,
  hexOf,
  keys,
  laptop,
  parties,
  passed,
  proofOf,
  refused,
  removalOf,
  seeds,
  sha256,
  VOUCHED,
  type PartyName,
} from './vector-parties.js'

// Makes the vectors of the plan's sections 4.9 and 4.10 from fixed texts, for the test that
// writes and holds packages/shared/fixtures/signed-block-vectors.json. It is exported from no
// index. Each verdict here is written out as the plan gives it, and each expected value of a
// passing case comes from the parties and `node:crypto`, never from the check under test.
// Every name and text is invented. The parties and the helpers its cases are made with are
// `vector-parties.ts`'s, which the instance's vectors share.

const PUBLISHED = at('2026-12-23T10:15:00Z')
const times = { createdAt: at('2026-12-10T09:00:00Z'), updatedAt: at('2026-12-10T09:30:00Z'), publishedAt: PUBLISHED }

/** The verdict of every case whose signature covers something else than what it travels with. */
const UNSIGNED = 'bad-signature'
/** The verdict of every case whose statement is not one its issuer signed for a device. */
const UNVOUCHED = 'bad-statement'

const signedBody = (body: object, by = desktop): object => asItStands('block', BLOCK_PURPOSE, body, by)

/** The documents most cases start from. */
function base() {
  const row = publishedBlock({ id: '019b4f2a-7c00-7000-8000-000000000001', author: keys.ana, content: 'Book the ferry', ...times })
  const page = publishedBlock({
    id: '019b4f2a-7c00-7000-8000-000000000002',
    author: keys.ana,
    content:
      'Plan the *autumn* walk with [[id:019b4f2a-7c00-7000-8000-000000000009][the harbour list]], ' +
      'and buy tickets at [[https://example.org/ferries][the ferry office]]',
    children: ['019b4f2a-7c00-7000-8000-000000000003', '019b4f2a-7c00-7000-8000-000000000004'],
    properties: [
      { name: 'Rating', values: [{ type: 'number', raw: '4.5' }] },
      { name: 'When', values: [{ type: 'date', raw: '2027-01-08T14:00/2027-01-08T15:30' }] },
      { name: 'Booked', values: [{ type: 'boolean', raw: 'true' }] },
      { name: 'Meet at', values: [{ type: 'free', raw: 'Harbour office', refBlockId: '019b4f2a-7c00-7000-8000-000000000009' }] },
    ],
    ...times,
  })
  const code = publishedBlock({
    id: '019b4f2a-7c00-7000-8000-000000000006',
    author: keys.ana,
    content: 'for (const stop of route) {\n\tvisit(stop)\n}',
    kind: 'code',
    ...times,
  })
  const shelf = publishedBlock({ id: '019b4f2a-7c00-7000-8000-000000000005', author: keys.bookshops, content: 'Second-hand shops by the river', ...times })
  const grant = makePublishGrant(seeds.bookshops, keys.bea, VOUCHED)
  const signedRow = signBlock(row, desktop.seed, desktop.proof)
  const signedPage = signBlock(page, desktop.seed, desktop.proof)
  const signedShelf = signBlock(shelf, seeds['bea-laptop'], proofOf('bea', 'bea-laptop'), grant)
  return { row, page, code, shelf, grant, signedRow, signedPage, signedShelf }
}
type Base = ReturnType<typeof base>

/** `value` with the members of every object in the opposite order, which leaves its canonical form alone. */
function reordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reordered)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([name, member]) => [name, reordered(member)]),
  )
}

/** Block cases 1 to 6: what passes. */
function passingBlocks({ row, page, code, signedRow, signedPage }: Base): BlockVector[] {
  const again = signBlock(row, laptop.seed, laptop.proof)
  const mood = { ...row, mood: 'calm', source: { list: 'spring', rank: 3 } }
  return [
    passed('row', 'A row signed by Ana’s computer.', signedRow, answerOf(row, 'ana', 'ana')),
    passed('page', 'A node with children, a mention, bold text, a web link and four properties.', signedPage, answerOf(page, 'ana', 'ana')),
    passed('code', 'A code block of three lines with a tab.', signBlock(code, desktop.seed, desktop.proof), answerOf(code, 'ana', 'ana')),
    {
      name: 'page-reordered',
      says: 'The page as a text with its members in another order and spaces between tokens: the same fingerprint.',
      // JSON.stringify writes a newline inside a string as an escape, so each newline here stands between two tokens.
      text: JSON.stringify(reordered(signedPage), null, 1).replaceAll(/\n */g, ' '),
      removals: [],
      expect: 'ok',
      ...answerOf(page, 'ana', 'ana'),
    },
    passed('signed-again', 'The row signed by Ana’s laptop: the same fingerprint and another signature.', again, answerOf(row, 'ana', 'ana')),
    passed('unknown-field', 'Fields a reader does not know are kept and verified.', signedBody(mood), answerOf(mood, 'ana', 'ana')),
  ]
}

/** Block cases 7 to 11: the body or its purpose doesn't match the signature. */
function tamperedBlocks({ row, page, signedRow, signedPage }: Base): BlockVector[] {
  const changed = (signed: SignedBlock, body: PublishedBlock, over: Partial<PublishedBlock>): object => ({ ...signed, block: { ...body, ...over } })
  return [
    refused('tampered-content', 'One character added to the content after signing.', changed(signedRow, row, { content: `${row.content}!` }), UNSIGNED),
    refused(
      'tampered-children',
      'One id added to the children after signing.',
      changed(signedPage, page, { children: [...(page.children ?? []), '019b4f2a-7c00-7000-8000-000000000008'] }),
      UNSIGNED,
    ),
    refused('tampered-time', 'The publish time moved after signing.', changed(signedRow, row, { published_at: '2026-12-23T10:15:01Z' }), UNSIGNED),
    refused('tampered-author', 'The author changed to another key after signing.', changed(signedRow, row, { author: keys.cai }), UNSIGNED),
    refused('wrong-purpose', 'The row signed with the purpose of a change.', { ...signedRow, sig: signAs(CHANGE_PURPOSE, row, desktop.seed) }, UNSIGNED),
  ]
}

/** `signer` with one character of its statement's signature changed. */
const brokenStatement = (signer: SignerProof): SignerProof => ({ ...signer, statement: { ...signer.statement, sig: broken(signer.statement.sig) } })

/** Block cases 12 to 15: the signer's proof is another's, or isn't a statement. */
function proofBlocks({ signedRow }: Base): BlockVector[] {
  const { signer } = signedRow
  const withSigner = (over: object): object => ({ ...signedRow, signer: { ...signer, ...over } })
  return [
    refused(
      'swapped-statement',
      'A statement in which another person vouches for Ana’s computer, so that a signer who is not the author needs a grant.',
      withSigner(proofOf('cai', DESKTOP)),
      'no-grant',
    ),
    refused('wrong-device', 'The proof names another device than its statement does.', withSigner({ device: keys['ana-laptop'] }), 'wrong-device'),
    refused('bad-statement', 'One character of the statement’s signature changed.', withSigner(brokenStatement(signer)), UNVOUCHED),
    refused('removal-as-statement', 'A removal in the statement’s place.', withSigner({ statement: removalOf('ana', DESKTOP) }), UNVOUCHED),
  ]
}

/** Block cases 16 to 20: removals, the valid ones and the ones that change nothing. */
function removalBlocks({ row, signedRow }: Base): BlockVector[] {
  const byLaptop = (over: Partial<PublishedBlock> = {}): [PublishedBlock, SignedBlock] => {
    const body = { ...row, id: '019b4f2a-7c00-7000-8000-000000000007', content: 'Water the plants', ...over }
    return [body, signBlock(body, laptop.seed, laptop.proof)]
  }
  const [body, signed] = byLaptop()
  const [, backdated] = byLaptop({ published_at: '2026-12-15T09:00:00Z' })
  const removal = removalOf('ana', 'ana-laptop')
  const ofDesktop = removalOf('ana', DESKTOP)
  return [
    refused('removed-device', 'A row signed by Ana’s laptop, which Ana has removed.', signed, 'removed', [removal]),
    refused('removed-device-backdated', 'The same, dated before the removal: no date counts.', backdated, 'removed', [removal]),
    passed('removed-device-unknown', 'The same row for a reader who knows of no removal.', signed, answerOf(body, 'ana', 'ana')),
    passed('removal-by-stranger', 'A removal of Ana’s computer signed by another person.', signedRow, answerOf(row, 'ana', 'ana'), [removalOf('cai', DESKTOP)]),
    passed('removal-broken', 'Ana’s removal with one character of its signature changed.', signedRow, answerOf(row, 'ana', 'ana'), [
      { ...ofDesktop, sig: broken(ofDesktop.sig) },
    ]),
  ]
}

/** Block cases 21 to 28: a shared node's version, and the grant that lets a member publish it. */
function sharedBlocks({ row, shelf, grant, signedRow, signedShelf }: Base): BlockVector[] {
  const byCai = signedBody(shelf, { seed: seeds['cai-laptop'], proof: proofOf('cai', 'cai-laptop') })
  const withGrant = (other: object): object => ({ ...byCai, grant: other })
  return [
    passed('shared-version', 'A shared node’s version signed by a member who holds its grant.', signedShelf, answerOf(shelf, 'bookshops', 'bea')),
    refused('never-a-member', 'A shared node’s version with no grant, by someone who was never a member.', byCai, 'no-grant'),
    refused('grant-of-another', 'The member’s grant beside a version by someone else.', withGrant(grant), 'bad-grant'),
    refused('grant-by-stranger', 'A grant that a stranger signed for themselves.', withGrant(makePublishGrant(seeds.cai, keys.cai, VOUCHED)), 'bad-grant'),
    refused(
      'grant-wrong-purpose',
      'A device statement from the node’s key in the grant’s place.',
      withGrant(makeDeviceStatement(seeds.bookshops, keys.cai, VOUCHED)),
      'bad-grant',
    ),
    refused('grant-broken', 'One character of the grant’s signature changed.', { ...signedShelf, grant: { ...grant, sig: broken(grant.sig) } }, 'bad-grant'),
    refused('member-removed-device', 'The member’s version, whose laptop the member has removed.', signedShelf, 'removed', [removalOf('bea', 'bea-laptop')]),
    passed(
      'own-block-with-grant',
      'A person’s own block with a stray grant beside it, which is not read.',
      { ...signedRow, grant },
      answerOf(row, 'ana', 'ana'),
    ),
  ]
}

/** Block cases 29 to 37: a shape the format refuses, each signed as it stands, so that its signature is good. */
function misshapenBlocks({ row, page }: Base): BlockVector[] {
  const { author: _author, ...noAuthor } = row
  const malformed = (name: string, says: string, body: object): BlockVector => refused(name, says, signedBody(body), 'malformed')
  const child = '019b4f2a-7c00-7000-8000-000000000003'
  return [
    refused('unknown-version', 'A body of version 2.', signedBody({ ...row, v: 2 }), 'unknown-version'),
    malformed('malformed-no-author', 'A body with no author.', noAuthor),
    malformed('malformed-id', 'An id with a space in it.', { ...row, id: 'two words' }),
    malformed('malformed-time', 'A time with milliseconds.', { ...row, published_at: '2026-12-23T10:15:00.000Z' }),
    malformed('malformed-fraction', 'A field the reader does not know holding 0.5.', { ...row, weight: 0.5 }),
    malformed('malformed-hex-case', 'The author in capitals.', { ...row, author: row.author.toUpperCase() }),
    malformed('malformed-null', 'A kind of null.', { ...row, kind: null }),
    malformed('malformed-child-twice', 'One child listed twice.', { ...page, children: [child, child] }),
    malformed('malformed-empty-list', 'An empty list of children, which is left out instead.', { ...page, children: [] }),
  ]
}

/** Block case 38, which cannot be signed, because its text has no canonical form: it is a text beside the row's signature. */
function surrogateBlock({ row, signedRow }: Base): BlockVector {
  return {
    name: 'malformed-surrogate',
    says: 'Content holding half of a surrogate pair, which has no canonical form.',
    text: JSON.stringify({ ...signedRow, block: { ...row, content: 'Book the ferry \ud800' } }),
    removals: [],
    expect: 'malformed',
  }
}

/** A grant beside a person's own document, which nobody reads, with no signature: its shape is not a grant's. */
function unsignedGrant(): object {
  const { sig: _sig, ...unsigned } = makePublishGrant(seeds.bookshops, keys.bea, VOUCHED)
  return unsigned
}

/**
 * Ana's desktop's proof with a statement that holds a fraction in a member no reader knows,
 * signed by Ana as it stands, so that only the shape of a statement refuses it.
 */
function fractionProof(): SignerProof {
  const { sig: _sig, ...body } = desktop.proof.statement
  const held = { ...body, weight: 0.5 }
  return { ...desktop.proof, statement: { ...held, sig: signBytes(seeds.ana, signingBytes('device', held)) } }
}

/** Block cases 39 to 42: the shapes of N3, listed last so that no earlier case moves. */
function laterShapeBlocks({ row, signedRow }: Base): BlockVector[] {
  // An object literal would set the prototype, so the member is parsed, as it arrives.
  const held = JSON.parse('{ "__proto__": 1 }') as object
  return [
    refused(
      'malformed-grant',
      'A person’s own block with a stray grant beside it that has no signature.',
      { ...signedRow, grant: unsignedGrant() },
      'malformed',
    ),
    refused('malformed-proto', 'A body with a member named __proto__, which a reader could lose.', signedBody({ ...row, ...held }), 'malformed'),
    refused('malformed-id-dots', 'An id of two dots, which a URL reads as a step in its path.', signedBody({ ...row, id: '..' }), 'malformed'),
    refused(
      'malformed-statement-fraction',
      'A signer’s statement holding 0.5 in a member no reader knows, which the statement’s issuer signed.',
      { ...signedRow, signer: fractionProof() },
      'malformed',
    ),
  ]
}

const ROOM = 'trip-plan-0123456789abcdef'

/** The change cases, with 89 fixed bytes, the size of a keystroke's update in the spike. */
function changeVectors(): ChangeVector[] {
  const bytes = Uint8Array.from({ length: 89 }, (_, i) => (i * 37 + 11) % 256)
  const otherBytes = bytes.map((byte, i) => (i === 88 ? (byte + 1) % 256 : byte))
  const updateHex = Buffer.from(bytes).toString('hex')
  const signed = signChange({ room: ROOM, author: keys.ana, bytes }, desktop.seed, desktop.proof)
  const byLaptop = signChange({ room: ROOM, author: keys.ana, bytes }, laptop.seed, laptop.proof)
  const slashed: ChangeBody = { ...signed.change, room: 'trip-plan/0123456789abcdef' }
  const of = (name: string, says: string, value: object, expect: ChangeVector['expect'], removals: DeviceRemoval[] = []): ChangeVector => ({
    name,
    says,
    signed: value,
    update_hex: updateHex,
    removals,
    expect,
  })
  return [
    { ...of('change', 'A change to a room by Ana’s computer.', signed, 'ok'), author: keys.ana },
    {
      ...of('change-other-bytes', 'The change’s envelope with one byte of its update changed.', signed, 'bad-digest'),
      update_hex: Buffer.from(otherBytes).toString('hex'),
    },
    of('change-room', 'The room changed after signing.', { ...signed, change: { ...signed.change, room: 'trip-plan-fedcba9876543210' } }, UNSIGNED),
    of('change-removed-device', 'A change by Ana’s laptop, which Ana has removed.', byLaptop, 'removed', [removalOf('ana', 'ana-laptop')]),
    of(
      'change-swapped-statement',
      'A statement in which another person vouches for Ana’s computer.',
      { ...signed, signer: proofOf('cai', DESKTOP) },
      'wrong-author',
    ),
    of('change-malformed', 'A room with a slash in it.', asItStands('change', CHANGE_PURPOSE, slashed), 'malformed'),
    of('change-unknown-version', 'A change of version 2.', asItStands('change', CHANGE_PURPOSE, { ...signed.change, v: BLOCK_VERSION + 1 }), 'unknown-version'),
    of('change-bad-statement', 'One character of the statement’s signature changed.', { ...signed, signer: brokenStatement(signed.signer) }, UNVOUCHED),
    of(
      'change-wrong-device',
      'The proof names another device than its statement does.',
      { ...signed, signer: { ...signed.signer, device: keys['ana-laptop'] } },
      'wrong-device',
    ),
  ]
}

const cardOf = (author: PartyName, name: string | undefined, issuedAt = PUBLISHED): ProfileBody =>
  makeProfile({ author: keys[author], ...(name === undefined ? {} : { name }), issuedAt })
const desktopCard = (card: ProfileBody): SignedProfile => signProfile(card, desktop.seed, desktop.proof)
/** A card signed as it stands, so that a name the maker refuses, or a version it can't write, reaches the check. */
const cardAsItStands = (body: object): object => asItStands('profile', PROFILE_PURPOSE, body)

/** Two cards of one second, the one every reader keeps given second, so that keeping the first fails the case. */
function sameSecond(): ProfileVector {
  const [one, other] = [desktopCard(cardOf('ana', 'Ana Lima')), desktopCard(cardOf('ana', 'Ana Lima Silva'))]
  const oneIsHigher = sha256(canonicalJson(one.profile)) > sha256(canonicalJson(other.profile))
  const [dropped, kept] = oneIsHigher ? [other, one] : [one, other]
  return {
    ...passed('cards-same-second', 'Two cards of one second: the one with the higher fingerprint is kept.', dropped, answerOf(kept.profile, 'ana', 'ana')),
    other: kept,
  }
}

/** The nine profile cases of the plan's section 4.10. */
function profileVectors(): ProfileVector[] {
  const card = cardOf('ana', 'Ana Lima')
  const unnamed = cardOf('ana', undefined)
  const shops = cardOf('bookshops', 'Bookshops by the river')
  const signed = desktopCard(card)
  const grant = makePublishGrant(seeds.bookshops, keys.bea, VOUCHED)
  const byLaptop = signProfile(card, laptop.seed, laptop.proof)
  return [
    passed('card', 'A card with a name.', signed, answerOf(card, 'ana', 'ana')),
    passed('card-no-name', 'A card with no name, which says the author shows none.', desktopCard(unnamed), answerOf(unnamed, 'ana', 'ana')),
    passed(
      'card-shared-node',
      'A shared node’s card by a member who holds its grant.',
      signProfile(shops, seeds['bea-laptop'], proofOf('bea', 'bea-laptop'), grant),
      answerOf(shops, 'bookshops', 'bea'),
    ),
    refused('card-removed-device', 'A card by Ana’s laptop, which Ana has removed.', byLaptop, 'removed', [removalOf('ana', 'ana-laptop')]),
    refused('card-name-tampered', 'A name changed after signing.', { ...signed, profile: { ...card, name: 'Ana Lima Silva' } }, UNSIGNED),
    refused('card-direction-override', 'A name with a right-to-left override.', cardAsItStands({ ...card, name: 'Ana\u202eLima' }), 'malformed'),
    refused('card-at', 'A name that looks like a handle.', cardAsItStands({ ...card, name: 'ana@aleph.example' }), 'malformed'),
    refused('card-unknown-version', 'A card of version 2.', cardAsItStands({ ...card, v: BLOCK_VERSION + 1 }), 'unknown-version'),
    sameSecond(),
  ]
}

/** The cases of the name's rules on the joiners, the look-alikes of @, broken text, what shows as nothing and tag characters. */
function nameVectors(): ProfileVector[] {
  const card = cardOf('ana', 'Ana Lima')
  const joined = cardOf('ana', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u{1F469}\u200d\u{1F4BB}')
  const surrogate = { ...desktopCard(card), profile: { ...card, name: 'Ana \ud800' } }
  const heart = cardOf('ana', 'Ana \u2764\ufe0f')
  // The black flag, the tag characters for `gbwls` and the cancel tag.
  const wales = cardOf('ana', 'Ana \u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}')
  return [
    passed('name-joiner-between', 'A joiner and a non-joiner, each between two visible characters.', desktopCard(joined), answerOf(joined, 'ana', 'ana')),
    refused('name-joiner-at-end', 'A joiner at the end of the name.', cardAsItStands({ ...card, name: 'Ana\u200d' }), 'malformed'),
    refused('name-fullwidth-at', 'A fullwidth @, which looks like an @.', cardAsItStands({ ...card, name: 'ana\uff20aleph.example' }), 'malformed'),
    {
      name: 'name-lone-surrogate',
      says: 'A name holding half of a surrogate pair, beside another card’s signature.',
      text: JSON.stringify(surrogate),
      removals: [],
      expect: 'malformed',
    },
    refused('name-blank', 'A name of two Hangul fillers, which shows as nothing.', cardAsItStands({ ...card, name: '\u3164\u3164' }), 'malformed'),
    passed('name-emoji-selector', 'A red heart: a variation selector directly after a visible character.', desktopCard(heart), answerOf(heart, 'ana', 'ana')),
    passed('name-flag-wales', 'The flag of Wales: a black flag, its tag characters and the cancel tag.', desktopCard(wales), answerOf(wales, 'ana', 'ana')),
    refused(
      'name-stray-tag',
      'A tag character with no black flag before it, which shows as nothing.',
      cardAsItStands({ ...card, name: 'Ana\u{E0067}' }),
      'malformed',
    ),
  ]
}

const RFC_PRIMITIVES = String.raw`     {
       "numbers": [333333333.33333329, 1E30, 4.50,
                   2e-3, 0.000000000000000000000000001],
       "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
       "literals": [null, true, false]
     }`
const RFC_SORTING = String.raw`     {
       "\u20ac": "Euro Sign",
       "\r": "Carriage Return",
       "\ufb33": "Hebrew Letter Dalet With Dagesh",
       "1": "One",
       "\ud83d\ude00": "Emoji: Grinning Face",
       "\u0080": "Control",
       "\u00f6": "Latin Small Letter O With Diaeresis"
     }`
/** RFC 8785's section 3.2.4: the bytes of its section 3.2.2 sample. */
const RFC_PRIMITIVES_HEX =
  '7b226c69746572616c73223a5b6e756c6c2c747275652c66616c73655d2c226e756d62657273223a5b3333333333333333332e333333333333332c31652b33302c342e352c302e3030322c31652d32375d2c22737472696e67223a22e282ac245c75303030665c6e4127425c225c5c5c5c5c222f227d'
/** RFC 8785's Appendix B, the 24 rows that have a JSON form: the double's 8 bytes, and the text it prints as. */
const RFC_NUMBERS = `
  0000000000000000 0                          8000000000000000 0
  0000000000000001 5e-324                     8000000000000001 -5e-324
  7fefffffffffffff 1.7976931348623157e+308    ffefffffffffffff -1.7976931348623157e+308
  4340000000000000 9007199254740992           c340000000000000 -9007199254740992
  4430000000000000 295147905179352830000      44b52d02c7e14af5 9.999999999999997e+22
  44b52d02c7e14af6 1e+23                      44b52d02c7e14af7 1.0000000000000001e+23
  444b1ae4d6e2ef4e 999999999999999700000      444b1ae4d6e2ef4f 999999999999999900000
  444b1ae4d6e2ef50 1e+21                      3eb0c6f7a0b5ed8c 9.999999999999997e-7
  3eb0c6f7a0b5ed8d 0.000001                   41b3de4355555553 333333333.3333332
  41b3de4355555554 333333333.33333325         41b3de4355555555 333333333.3333333
  41b3de4355555556 333333333.3333334          41b3de4355555557 333333333.33333343
  becbf647612f3696 -0.0000033333333333333333  43143ff3c1cb0959 1424953923781206.2
`
/** The string of `aleph-strings` as a JSON text, escaped so that the file shows what it holds. */
const ALEPH_STRINGS = String.raw`"/<>&\u007f\u2028\b\f\t\u00e9e\u0301\ud83c\udf0a"`
/** Its canonical text written by hand: the backspace, form feed and tab as their short escapes, every other character as itself. */
const ALEPH_STRINGS_CANONICAL = '"/<>&\u007f\u2028' + String.raw`\b\f\t` + '\u00e9e\u0301\u{1F30A}"'

function canonicalVectors(): CanonicalVector[] {
  const words = RFC_NUMBERS.trim().split(/\s+/)
  const numbers = words.filter((_, i) => i % 2 === 0).map((ieee_hex, i) => ({ ieee_hex, text: words[i * 2 + 1] ?? '' }))
  return [
    {
      name: 'rfc8785-3.2.2',
      says: 'The sample of RFC 8785, section 3.2.2, and the bytes of its section 3.2.4.',
      check: 'bytes',
      input_text: RFC_PRIMITIVES,
      expect_hex: RFC_PRIMITIVES_HEX,
    },
    {
      name: 'rfc8785-3.2.3',
      says: 'The sorting sample of RFC 8785, section 3.2.3, by its values in the RFC’s order.',
      check: 'order',
      input_text: RFC_SORTING,
      expect_values: [
        'Carriage Return',
        'One',
        'Control',
        'Latin Small Letter O With Diaeresis',
        'Euro Sign',
        'Emoji: Grinning Face',
        'Hebrew Letter Dalet With Dagesh',
      ],
    },
    { name: 'rfc8785-appendix-b', says: 'The numbers of RFC 8785’s Appendix B that have a JSON form.', check: 'numbers', numbers },
    {
      name: 'aleph-strings',
      says: 'Characters that JSON writers escape in different ways: RFC 8785 escapes the backspace, form feed and tab, and writes the others as they are.',
      check: 'bytes',
      input_text: ALEPH_STRINGS,
      expect_hex: hexOf(ALEPH_STRINGS_CANONICAL),
    },
    { name: 'lone-surrogate', says: 'Half of a surrogate pair is refused.', check: 'refused', input_text: String.raw`"\ud800"` },
  ]
}

/** A card whose proof, or whose grant, doesn't let its signer speak for its author. */
function cardProofVectors(): ProfileVector[] {
  const signed = desktopCard(cardOf('ana', 'Ana Lima'))
  const shops = cardOf('bookshops', 'Bookshops by the river')
  const byCai = asItStands('profile', PROFILE_PURPOSE, shops, { seed: seeds['cai-laptop'], proof: proofOf('cai', 'cai-laptop') })
  return [
    refused('card-bad-statement', 'One character of the statement’s signature changed.', { ...signed, signer: brokenStatement(signed.signer) }, UNVOUCHED),
    refused(
      'card-wrong-device',
      'The proof names another device than its statement does.',
      { ...signed, signer: { ...signed.signer, device: keys['ana-laptop'] } },
      'wrong-device',
    ),
    refused('card-no-grant', 'A shared node’s card with no grant, by someone who was never a member.', byCai, 'no-grant'),
    refused(
      'card-bad-grant',
      'The member’s grant beside a card by someone else.',
      { ...byCai, grant: makePublishGrant(seeds.bookshops, keys.bea, VOUCHED) },
      'bad-grant',
    ),
  ]
}

/** A flag written as its tag characters: the black flag, a tag for each letter of `code`, and the cancel tag. */
const flag = (code: string): string => `\u{1F3F4}${Array.from(code, (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')}\u{E007F}`

/** Names that pass at the edge of a rule: the longest one, counted in code points, and the two flags the case above leaves out. */
function passingNameVectors(): ProfileVector[] {
  const passing = (name: string, says: string, held: string): ProfileVector => {
    const card = cardOf('ana', held)
    return passed(name, says, desktopCard(card), answerOf(card, 'ana', 'ana'))
  }
  return [
    passing('name-longest', '64 emoji: 64 code points, which are 128 UTF-16 units and 256 bytes of UTF-8.', '🌊'.repeat(64)),
    passing('name-flag-england', 'The flag of England, written with its tag characters.', `Ana ${flag('gbeng')}`),
    passing('name-flag-scotland', 'The flag of Scotland, written with its tag characters.', `Ana ${flag('gbsct')}`),
  ]
}

/** A name for each rule, or part of one, that the cases above leave untested. Each breaks that rule alone. */
const REFUSED_NAMES: ReadonlyArray<readonly [name: string, says: string, held: string]> = [
  ['name-empty', 'An empty name.', ''],
  ['name-too-long', '65 code points.', 'a'.repeat(65)],
  ['name-nfd', 'An e and a combining accent, which NFC writes as one code point.', 'Jose\u0301'],
  ['name-space-at-start', 'A no-break space at the start.', '\u00a0Ana'],
  ['name-space-at-end', 'An ideographic space at the end.', 'Ana\u3000'],
  ['name-two-spaces', 'A space and a no-break space in a row.', 'Ana \u00a0Lima'],
  ['name-line-break', 'A line break, which is a control character.', 'Ana\nLima'],
  ['name-line-separator', 'A line separator.', 'Ana\u2028Lima'],
  ['name-small-at', 'A small @ (U+FE6B), which looks like an @.', '\ufe6bana'],
  ['name-joiner-beside-space', 'A joiner beside a space.', 'Ana \u200dLima'],
  ['name-selector-at-start', 'A variation selector at the start.', '\ufe0fAna'],
  ['name-selector-doubled', 'Two variation selectors in a row.', 'Ana \u2764\ufe0f\ufe0f'],
  ['name-blank-braille', 'A blank braille pattern, which shows as nothing.', 'Ana\u2800Lima'],
  ['name-blank-khitan', 'A Khitan small script filler (U+16FE4), which shows as nothing.', 'Ana\u{16FE4}Lima'],
  ['name-blank-notehead', 'A musical null notehead (U+1D159), which shows as nothing.', 'Ana\u{1D159}'],
  ['name-private-use', 'A private-use character (U+E000), which each font draws its own way.', 'Ana \ue000'],
  ['name-unassigned', 'U+1FA8B, which Unicode 17.0 leaves unassigned and 18.0 assigns: every reader refuses it.', 'Ana \u{1FA8B}'],
  ['name-other-flag', 'A tag sequence for a region that is none of the three flags.', `Ana ${flag('usca')}`],
]

function refusedNameVectors(): ProfileVector[] {
  const card = cardOf('ana', 'Ana Lima')
  return REFUSED_NAMES.map(([name, says, held]) => refused(name, says, cardAsItStands({ ...card, name: held }), 'malformed'))
}

/** The card with the same stray grant as block case 39. */
function malformedGrantCard(): ProfileVector {
  const signed = desktopCard(cardOf('ana', 'Ana Lima'))
  return refused(
    'card-malformed-grant',
    'A person’s own card with a stray grant beside it that has no signature.',
    { ...signed, grant: unsignedGrant() },
    'malformed',
  )
}

/** A card whose statement holds a member named __proto__, outside the body its signature covers. */
function protoStatementCard(): ProfileVector {
  const signed = desktopCard(cardOf('ana', 'Ana Lima'))
  // An object literal would set the prototype, so the member is parsed, as it arrives.
  const held = JSON.parse('{ "__proto__": 1 }') as object
  return refused(
    'card-proto-in-statement',
    'A card whose device statement holds a member named __proto__, which a reader could lose.',
    { ...signed, signer: { ...signed.signer, statement: { ...signed.signer.statement, ...held } } },
    'malformed',
  )
}

/** The whole file, made from the seed texts: the same every time, since ed25519 signs a text one way. */
export function buildSignedBlockVectors(): SignedBlockVectors {
  const from = base()
  return {
    v: BLOCK_VERSION,
    parties: parties(),
    canonical: canonicalVectors(),
    // The signing bytes written out by hand: the format's prefix, the purpose and the canonical body, one line each.
    signing: { case: 'row', signing_hex: hexOf(`${SIGNING_PREFIX}\n${BLOCK_PURPOSE}\n${canonicalJson(from.row)}`) },
    blocks: [
      ...passingBlocks(from),
      ...tamperedBlocks(from),
      ...proofBlocks(from),
      ...removalBlocks(from),
      ...sharedBlocks(from),
      ...misshapenBlocks(from),
      surrogateBlock(from),
      ...laterShapeBlocks(from),
    ],
    changes: changeVectors(),
    profiles: [
      ...profileVectors(),
      ...nameVectors(),
      ...cardProofVectors(),
      ...passingNameVectors(),
      ...refusedNameVectors(),
      malformedGrantCard(),
      protoStatementCard(),
    ],
  }
}
