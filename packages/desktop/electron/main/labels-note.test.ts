// The note of a rename's catch-up (EA15b part 2d, `labels-note.ts`): what
// the index lists as behind, written into the folder's `.aleph/` for a
// rebuild from the files to read.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BehindEntry } from './services/labels-behind.js'
import { LABELS_NOTE_FILE, parseLabelsNote, readLabelsNote, readLabelsNoteText, renderLabelsNote, writeLabelsNote } from './labels-note.js'

const A = 'aa000000-0000-4000-a000-000000000001'
const B = 'bb000000-0000-4000-a000-000000000002'

let folder: string
const file = () => join(folder, '.aleph', LABELS_NOTE_FILE)

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'aleph-labels-note-'))
  // A workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  writeFileSync(join(folder, 'home.org'), '')
})

afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

describe("the note of a rename's catch-up", () => {
  it('renders sorted by id, one node a line, and parses back', () => {
    const note = new Map<string, BehindEntry>([
      [B, { name: 'terminado', was: ['done', 'feito'] }],
      [A, { name: 'Phase 1 — Local', was: ['Phase 1'] }],
    ])
    const text = renderLabelsNote(note)
    expect(text).toBe(
      '{\n' +
        `  "${A}": {"name":"Phase 1 — Local","was":["Phase 1"]},\n` +
        `  "${B}": {"name":"terminado","was":["done","feito"]}\n` +
        '}\n',
    )
    expect([...parseLabelsNote(text)]).toEqual([
      [A, { name: 'Phase 1 — Local', was: ['Phase 1'] }],
      [B, { name: 'terminado', was: ['done', 'feito'] }],
    ])
    // Through the folder, by a temporary file renamed over it.
    writeLabelsNote(folder, text)
    expect(readFileSync(file(), 'utf8')).toBe(text)
    expect(readLabelsNoteText(folder)).toBe(text)
    expect(readLabelsNote(folder)).toEqual(parseLabelsNote(text))
    expect(existsSync(`${file()}.${process.pid}.tmp`)).toBe(false)
  })

  it('renders nothing for no node, and its write removes the file', () => {
    expect(renderLabelsNote(new Map())).toBe('')
    expect(readLabelsNoteText(folder)).toBe('')
    expect(readLabelsNote(folder).size).toBe(0)
    writeLabelsNote(folder, renderLabelsNote(new Map([[A, { name: 'New', was: ['Old'] }]])))
    expect(existsSync(file())).toBe(true)
    writeLabelsNote(folder, renderLabelsNote(new Map()))
    expect(existsSync(file())).toBe(false)
    // With no file there, nothing to remove.
    writeLabelsNote(folder, '')
    expect(existsSync(file())).toBe(false)
  })

  it("reads a file that isn't the note's shape as none, and says so once", () => {
    mkdirSync(join(folder, '.aleph'), { recursive: true })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Each shape with the refusal it takes: JSON's own, or the note's (MD9, docs/test-audit.md).
      const entry = new RegExp(`the note's entry for ${A} has another shape`)
      const shapes: Array<[string, RegExp | typeof SyntaxError]> = [
        ['not json', SyntaxError],
        ['[]', /the note is no object/],
        ['null', /the note is no object/],
        [`{"${A}": "Phase 1"}`, entry],
        [`{"${A}": {"name": "New"}}`, entry],
        [`{"${A}": {"name": "New", "was": "Old"}}`, entry],
        [`{"${A}": {"name": 1, "was": []}}`, entry],
        [`{"${A}": {"name": "New", "was": ["Old", 2]}}`, entry],
      ]
      for (const [text, refusal] of shapes) {
        expect(() => parseLabelsNote(text)).toThrow(refusal)
        writeFileSync(file(), text)
        errors.mockClear()
        expect(readLabelsNote(folder).size).toBe(0)
        expect(errors).toHaveBeenCalledTimes(1)
      }
    } finally {
      errors.mockRestore()
    }
  })
})
