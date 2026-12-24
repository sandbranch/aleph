// A built row's keys and a tag's text formula in the file
// (docs/plans/built-text.md, D5): `:TEXT:`, `:BUILT:` and `:TEXT_BY:`.

import { describe, expect, it } from 'vitest'
import { hostTimeZone, present } from '@aleph/shared'
import { parse as parseIn } from './parse.js'
import { headingHash, serialize } from './serialize.js'
import { emptySerializeData, type SerializeData } from './serialize-types.js'
import { ROOT_BLOCK_ID, TAGS_BLOCK_ID } from './types.js'

const ZONE = hostTimeZone()
const parse = (text: string) => parseIn(text, ZONE)

const TAG = 'bb000000-0000-4000-a000-000000000002'
const ROW = 'cc000000-0000-4000-a000-000000000003'
const STAMP = '[2026-10-18 Sun 21:10]'
const AT = new Date(2026, 9, 18, 21, 10).getTime()
const BUILT = 'Kickoff — Ada Brook · 16 Oct'

/** A workspace of one tag and one row carrying it, the row's text `heading`. */
function workspace(heading: string): SerializeData {
  const data = emptySerializeData(ZONE)
  data.blocks.set(ROOT_BLOCK_ID, ['Root', AT])
  data.blocks.set(TAGS_BLOCK_ID, ['Tags', AT])
  data.blocks.set(TAG, ['meeting', AT])
  data.blocks.set(ROW, [heading, AT])
  data.children.set(ROOT_BLOCK_ID, [TAGS_BLOCK_ID, ROW])
  data.children.set(TAGS_BLOCK_ID, [TAG])
  data.tags.set(ROW, ['meeting'])
  return data
}

const rowOf = (text: string) => present(parse(text).find((b) => b.id === ROW))

describe('the drawer keys of built text', () => {
  it('reads each key as written, an empty :TEXT: as empty text, and none as a property', () => {
    const [a, b, c] = parse(
      `* x\n:PROPERTIES:\n:ID: a\n:TEXT: Kickoff [[id:p][Ada]]\n:BUILT: 0a1b2c3d\n:TEXT_BY: #meeting\n:END:\n` +
        `* y\n:PROPERTIES:\n:ID: b\n:TEXT:\n:TEXT_BY: typed\n:END:\n` +
        `* z\n:PROPERTIES:\n:ID: c\n:END:\n`,
    )
    expect(a).toMatchObject({ typedText: 'Kickoff [[id:p][Ada]]', builtHash: '0a1b2c3d', textBy: '#meeting', properties: [] })
    expect(b).toMatchObject({ typedText: '', builtHash: null, textBy: 'typed', properties: [] })
    expect(c).toMatchObject({ typedText: null, builtHash: null, textBy: null })
  })

  it('writes :TEXT: and :BUILT: right after the times when the typed text differs from the heading, and reads them back', () => {
    const data = workspace(BUILT)
    data.builtRows.set(ROW, { typed: 'Kickoff', stopped: false, by: null })
    const out = serialize(data)
    expect(out).toContain(`* ${BUILT}  :meeting:\n:PROPERTIES:\n:ID: ${ROW}\n:CREATED: ${STAMP}\n:TEXT: Kickoff\n:BUILT: ${headingHash(BUILT)}\n:END:\n`)
    expect(rowOf(out)).toMatchObject({ content: BUILT, typedText: 'Kickoff', builtHash: headingHash(BUILT), textBy: null })
  })

  it('writes no key for a row whose typed text is its heading', () => {
    const data = workspace('Kickoff')
    data.builtRows.set(ROW, { typed: 'Kickoff', stopped: false, by: null })
    const out = serialize(data)
    expect(out).not.toMatch(/:TEXT:|:BUILT:|:TEXT_BY:/u)
  })

  it('writes an empty typed text as a :TEXT: with nothing after it', () => {
    const data = workspace('Ada Brook · 16 Oct')
    data.builtRows.set(ROW, { typed: '', stopped: false, by: null })
    const out = serialize(data)
    expect(out).toContain(`:TEXT:\n:BUILT: ${headingHash('Ada Brook · 16 Oct')}\n`)
    expect(rowOf(out).typedText).toBe('')
  })

  it('writes a stopped row as :TEXT_BY: typed, with its :TEXT: and no :BUILT:', () => {
    const data = workspace('Kickoff, moved to Friday')
    data.builtRows.set(ROW, { typed: 'Kickoff', stopped: true, by: null })
    const out = serialize(data)
    expect(out).toContain(`:CREATED: ${STAMP}\n:TEXT_BY: typed\n:TEXT: Kickoff\n:END:\n`)
    expect(rowOf(out)).toMatchObject({ textBy: 'typed', typedText: 'Kickoff', builtHash: null })
  })

  it('names the building tag while another with a formula is on the row', () => {
    const data = workspace(BUILT)
    data.builtRows.set(ROW, { typed: 'Kickoff', stopped: false, by: 'meeting' })
    expect(rowOf(serialize(data)).textBy).toBe('#meeting')
  })

  it('writes the typed text with its links and markup', () => {
    const typed = 'Kickoff with [[id:dd000000-0000-4000-a000-000000000004][Ada]] *now*'
    const data = workspace(BUILT)
    data.builtRows.set(ROW, { typed, stopped: false, by: null })
    expect(rowOf(serialize(data)).typedText).toBe(typed)
  })

  it('writes a tag whose formula builds its rows as :TEXT_BY: formula, after its clippings, only on a tag', () => {
    const data = workspace('Kickoff')
    data.tagClippings.add(TAG)
    data.tagTextFormulas.add(TAG)
    data.tagTextFormulas.add(ROW)
    const out = serialize(data)
    expect(out).toContain(`:CREATED: ${STAMP}\n:CLIPPINGS: on\n:TEXT_BY: formula\n:END:\n`)
    expect(out.match(/:TEXT_BY:/gu)).toHaveLength(1)
    expect(parse(out).find((b) => b.id === TAG)?.textBy).toBe('formula')
  })

  it('reads a :TEXT: that Emacs padded to its column without the padding, as Org reads it', () => {
    // `org-set-property` writes the value after the key padded to ten characters (`org-property-format`).
    const [a, b] = parse(`* x\n:PROPERTIES:\n:ID: a\n:TEXT:     Weekly standup\n:END:\n* y\n:PROPERTIES:\n:ID: b\n:TEXT:\t Kickoff\n:END:\n`)
    expect(a?.typedText).toBe('Weekly standup')
    expect(b?.typedText).toBe('Kickoff')
  })

  it('hashes a heading as eight hex digits', () => {
    expect(headingHash(BUILT)).toMatch(/^[0-9a-f]{8}$/u)
    expect(headingHash(BUILT)).not.toBe(headingHash(`${BUILT}!`))
  })

  it('hashes a heading without the spaces it ends in, so tags Emacs realigns read as the same heading', () => {
    // Emacs puts a heading's tags at its column (`org-tags-column`), and the spaces before them are read as text.
    const realigned = rowOf(`* ${BUILT}${' '.repeat(40)}:meeting:\n:PROPERTIES:\n:ID: ${ROW}\n:TEXT: Kickoff\n:BUILT: ${headingHash(BUILT)}\n:END:\n`)
    expect(realigned.content).toBe(BUILT)
    expect(headingHash(realigned.content)).toBe(realigned.builtHash)
    expect(headingHash(`${BUILT} `)).toBe(headingHash(BUILT))
    expect(headingHash(` ${BUILT}`)).not.toBe(headingHash(BUILT))
  })
})
