import { describe, expect, it } from 'vitest'
import { cleanUpBody, cleanUpTitle, unusedLine, type SystemWords } from './storage-words.js'

const MAC: SystemWords = { system: 'macOS', fileManager: 'Finder', trash: 'Finder’s Trash' }
const WINDOWS: SystemWords = { system: 'The system', fileManager: 'your file manager', trash: 'the Recycle Bin' }
const sized = (...bytes: number[]) => bytes.map((b) => ({ bytes: b }))

describe('what Settings › Storage says of the unused attachments (A3)', () => {
  it('counts them in a whole sentence per count, with thousands separators', () => {
    expect(unusedLine({ moving: null, unused: null, cleaned: null }, MAC)).toBe('Counting…')
    expect(unusedLine({ moving: null, unused: [], cleaned: null }, MAC)).toBe('Every file here is linked from a node.')
    expect(unusedLine({ moving: null, unused: sized(5), cleaned: null }, MAC)).toBe('1 file (5 B) isn’t linked from any node.')
    expect(unusedLine({ moving: null, unused: sized(...Array<number>(1200).fill(1024)), cleaned: null }, MAC)).toBe('1,200 files (1.2 MB) aren’t linked from any node.')
    expect(unusedLine({ moving: 1200, unused: sized(5), cleaned: null }, MAC)).toBe('Moving 1,200 files to Finder’s Trash…')
  })

  it('says what a clean-up moved, naming the system’s trash apart from Aleph’s', () => {
    expect(unusedLine({ moving: null, unused: [], cleaned: { refused: 0, moved: 1, failed: false } }, MAC)).toBe('Aleph moved 1 file to Finder’s Trash.')
    expect(unusedLine({ moving: null, unused: [], cleaned: { refused: 0, moved: 26, failed: false } }, WINDOWS)).toBe('Aleph moved 26 files to the Recycle Bin.')
  })

  it('names what the system kept right after the count that holds it, then the others moved', () => {
    expect(unusedLine({ moving: null, unused: sized(5), cleaned: { refused: 1, moved: 3, failed: false } }, MAC)).toBe(
      '1 file (5 B) isn’t linked from any node. macOS didn’t let Aleph move it. You can move it in Finder. Aleph moved the other 3 files to Finder’s Trash.',
    )
    expect(unusedLine({ moving: null, unused: sized(5, 5), cleaned: { refused: 2, moved: 1, failed: false } }, MAC)).toBe(
      '2 files (10 B) aren’t linked from any node. macOS didn’t let Aleph move them. You can move them in Finder. Aleph moved the other file to Finder’s Trash.',
    )
    expect(unusedLine({ moving: null, unused: sized(5, 5, 5), cleaned: { refused: 1, moved: 0, failed: false } }, MAC)).toBe(
      '3 files (15 B) aren’t linked from any node. macOS didn’t let Aleph move one of them. You can move it in Finder.',
    )
    expect(unusedLine({ moving: null, unused: sized(5, 5, 5), cleaned: { refused: 2, moved: 0, failed: false } }, WINDOWS)).toBe(
      '3 files (15 B) aren’t linked from any node. The system didn’t let Aleph move 2 of them. You can move those in your file manager.',
    )
  })

  it('says a clean-up that failed whole in its own words, never the error’s', () => {
    expect(unusedLine({ moving: null, unused: sized(5), cleaned: { refused: 0, moved: 0, failed: true } }, MAC)).toBe(
      '1 file (5 B) isn’t linked from any node. The clean-up didn’t finish. Try again.',
    )
  })

  it('asks before the clean-up with the action as its title, and says what Undo can’t bring back', () => {
    expect(cleanUpTitle(1, MAC)).toBe('Move 1 unused file to Finder’s Trash?')
    expect(cleanUpTitle(1200, MAC)).toBe('Move 1,200 unused files to Finder’s Trash?')
    expect(cleanUpBody(1, 70, MAC)).toBe('No node links to this file (70 B). Undo can’t bring it back. It waits in Finder’s Trash until you empty it.')
    expect(cleanUpBody(3, 3 * 1024 * 1024, WINDOWS)).toBe(
      'No node links to these 3 files (3.0 MB). Undo can’t bring them back. They wait in the Recycle Bin until you empty it.',
    )
  })

  it('says why Clean up is held, in place of a claim that every file is linked (backlog #1353)', () => {
    expect(unusedLine({ moving: null, unused: [], cleaned: null, held: 'not-writer' }, MAC)).toBe('Another computer looks after these files. Clean up from there.')
    expect(unusedLine({ moving: null, unused: [], cleaned: null, held: 'not-in-step' }, MAC)).toBe('This computer is still catching up with your others. Clean up waits until it has.')
    expect(unusedLine({ moving: null, unused: [], cleaned: null, held: 'other-apart' }, MAC)).toBe(
      'Another of your computers may have changes that haven’t reached this one. Open Aleph on it, and Clean up will wait until they arrive.',
    )
    expect(unusedLine({ moving: null, unused: null, cleaned: null, held: 'not-writer' }, MAC)).toBe('Counting…')
    expect(unusedLine({ moving: null, unused: [], cleaned: null, held: null }, MAC)).toBe('Every file here is linked from a node.')
  })
})
