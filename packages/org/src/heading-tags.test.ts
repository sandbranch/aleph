// The tags at a heading's end, and what is left of its text. The spaces left
// at the text's end go in `readHeadingLine`, once the keyword is read (#1739).

import { describe, expect, it } from 'vitest'
import { parseHeadingTags } from './heading-tags.js'

describe('parseHeadingTags', () => {
  it("reads Org's @, # and % in a tag", () => {
    expect(parseHeadingTags('Call Ana  :work:@home:')).toEqual({ content: 'Call Ana', tags: ['work', '@home'] })
    expect(parseHeadingTags('Budget  :50%:c#:')).toEqual({ content: 'Budget', tags: ['50%', 'c#'] })
  })

  it('consumes exactly the two-space delimiter', () => {
    expect(parseHeadingTags('Ada Moreno  :person:')).toEqual({
      content: 'Ada Moreno',
      tags: ['person'],
    })
  })

  it('keeps a space that belongs to the content', () => {
    // Three spaces: one is content, two are the delimiter.
    expect(parseHeadingTags('Ada Moreno   :person:')).toEqual({
      content: 'Ada Moreno ',
      tags: ['person'],
    })
  })

  it('keeps several content spaces, anchoring on the last delimiter', () => {
    expect(parseHeadingTags('note    :a:b:')).toEqual({
      content: 'note  ',
      tags: ['a', 'b'],
    })
  })

  it('reads tags after one space, as Org does', () => {
    expect(parseHeadingTags('Note :work:')).toEqual({ content: 'Note', tags: ['work'] })
    expect(parseHeadingTags('Call Ana :work:@home:')).toEqual({ content: 'Call Ana', tags: ['work', '@home'] })
    expect(parseHeadingTags('Note\t:work:')).toEqual({ content: 'Note', tags: ['work'] })
    // A heading with no text: the space after the stars is the one.
    expect(parseHeadingTags(' :work:')).toEqual({ content: '', tags: ['work'] })
  })

  it('after one space, takes a run only when every tag in it is one', () => {
    expect(parseHeadingTags('ratio :1.5:')).toEqual({ content: 'ratio :1.5:', tags: [] })
    expect(parseHeadingTags('see :a:b.c:')).toEqual({ content: 'see :a:b.c:', tags: [] })
    expect(parseHeadingTags('Note :see this:')).toEqual({ content: 'Note :see this:', tags: [] })
    expect(parseHeadingTags('time 10:30:')).toEqual({ content: 'time 10:30:', tags: [] })
  })

  // These two moved from leaf.test.ts's guards, whose other two the cases above hold (O10, docs/test-audit.md).
  it('reads two tags after two spaces', () => {
    expect(parseHeadingTags('X  :person:vip:')).toEqual({ content: 'X', tags: ['person', 'vip'] })
  })

  it('reads a tag with accented letters', () => {
    expect(parseHeadingTags('Ideia  :reunião:')).toEqual({ content: 'Ideia', tags: ['reunião'] })
  })

  it('leaves a colon run with a space inside it as content', () => {
    expect(parseHeadingTags('Note  :see this:')).toEqual({
      content: 'Note  :see this:',
      tags: [],
    })
  })

  it('round-trips the way the writer re-emits it', () => {
    // The writer emits `${content}  :${tags.join(':')}:`, so a heading whose
    // content ends in spaces must come back byte-for-byte.
    for (const content of ['Ada Moreno', 'Ada Moreno ', 'note  ']) {
      const line = `${content}  :person:`
      const parsed = parseHeadingTags(line)
      expect(`${parsed.content}  :${parsed.tags.join(':')}:`).toBe(line)
    }
  })

  it('keeps a colon run inside the text, and a run holding a word that is no tag', () => {
    // A run before the heading's end is no tags: the text after it stays.
    expect(parseHeadingTags('see :x: later')).toEqual({ content: 'see :x: later', tags: [] })
    expect(parseHeadingTags('at :x: and  :y:')).toEqual({ content: 'at :x: and', tags: ['y'] })
    // A run with a word that is no tag is text, after one space or two.
    expect(parseHeadingTags('ratio  :1.5:')).toEqual({ content: 'ratio  :1.5:', tags: [] })
    expect(parseHeadingTags('ratio :1.5:')).toEqual({ content: 'ratio :1.5:', tags: [] })
  })
})
