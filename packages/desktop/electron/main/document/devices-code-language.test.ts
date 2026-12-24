// A row made a code block in a language on one computer as the other made it
// a formula (backlog #1848). A merge keeps each field's latest write, so it
// could join the formula to the language, which the files write only for a
// code block: the computer that writes the files saved the formula without
// it, and a computer new to the workspace, loading those files and reading
// what the logs changed past the base, held the formula without the language
// the others' indexes held. The same merge could keep the code's lines in the
// formula's text, which the files write on one line (backlog #1874). The
// computer that writes the files settles both as it takes the merge
// (`merge-upkeep.ts`), as a kind change on one computer does.
//
// The labels that follow the row's name follow it too (backlog #1923): a
// kind change taken from the other computer moves them as it moves them
// there, and the line the upkeep puts the text on moves them again, from the
// code's first line the take named the row by.

import { describe, expect, it } from 'vitest'
import { CODE_KIND, FORMULA_KIND, formatOrgLink } from '@aleph/shared'
import { setBlockNote, updateBlock } from '../services/block-edits.js'
import { blockLabel, setCodeHeader } from '../services/code-blocks.js'
import { setBlockKind } from '../services/search.js'
import { MENTION, PERSON, WRITE } from '../../../test-support/writer-workspace.js'
import { exchange, loadsAsSaved, same, settled, withDevices, type Device } from '../../../test-support/devices.js'

/** Edits enough to `WRITE` on `d` that the kind it gives the row next wins the merge. */
function editsFirst(d: Device): void {
  for (const note of ['One', 'Two', 'Three']) {
    setBlockNote(d.ctx, WRITE, note)
    settled(d)
  }
}

/** The code the row is given, on lines of its own, as a code block holds it. */
const CODE = 'print(1)\n  print(2)\n'

/** Which of the two writes the files: `a` or `b`. */
const writing = (writer: 'a' | 'b') => (writer === 'a' ? ([true, false] as const) : ([false, true] as const))

/**
 * The two computers read alike, and each one's `columns` of `id` with how a
 * load of its files reads otherwise than its index: none, so a computer
 * joining from them reads the row as the others.
 */
function held(a: Device, b: Device, id = WRITE, columns = 'kind, code_header, content'): Array<{ row: unknown; load: string[] }> {
  same(a, b, 'after')
  return [a, b].map((d) => ({
    row: d.ctx.db.prepare(`SELECT ${columns} FROM blocks WHERE id = ?`).get(id),
    load: loadsAsSaved(d.ctx.db),
  }))
}

/** What `held` gives when both hold `row` and their files load as their indexes. */
const both = (row: object) => [
  { row, load: [] },
  { row, load: [] },
]

/** `WRITE` made code in python, on lines, on `a` as `b` made it a formula; the kind given later wins the merge. */
function codeAndFormula(a: Device, b: Device, wins: typeof CODE_KIND | typeof FORMULA_KIND): void {
  if (wins === CODE_KIND) editsFirst(a)
  setBlockKind(a.ctx, WRITE, CODE_KIND)
  setCodeHeader(a.ctx, WRITE, 'python')
  updateBlock(a.ctx, WRITE, CODE, null)
  settled(a)
  if (wins === FORMULA_KIND) editsFirst(b)
  setBlockKind(b.ctx, WRITE, FORMULA_KIND)
  settled(b)
  exchange([a, b])
}

/** `WRITE` a code block on both, turned into text on `a` as `b` wrote its code again, later. */
function textAndCode(a: Device, b: Device): void {
  setBlockKind(a.ctx, WRITE, CODE_KIND)
  updateBlock(a.ctx, WRITE, CODE, null)
  settled(a)
  exchange([a, b])
  setBlockKind(a.ctx, WRITE, null)
  settled(a)
  editsFirst(b)
  updateBlock(b.ctx, WRITE, 'print(3)\n  print(4)\n', null)
  settled(b)
  exchange([a, b])
}

describe('a row made code in a language on one computer as the other made it a formula', () => {
  for (const [wins, header, text] of [
    // The formula's text on one line, as the files write it and a kind change leaves it.
    [FORMULA_KIND, null, 'print(1)   print(2)'],
    [CODE_KIND, 'python', CODE],
  ] as const) {
    for (const writer of ['a', 'b'] as const) {
      it(`the ${wins} wins the merge and keeps ${header ?? 'no language'} and its text, on both and in the files, ${writer} writing them`, async () => {
        await withDevices((a, b) => {
          codeAndFormula(a, b, wins)
          expect(held(a, b)).toEqual(both({ kind: wins, code_header: header, content: text }))
        }, writing(writer))
      })
    }
  }
})

describe('a code block turned into text on one computer as the other wrote its code again', () => {
  for (const writer of ['a', 'b'] as const) {
    it(`the text keeps the later code on one line, on both and in the files, ${writer} writing them`, async () => {
      await withDevices((a, b) => {
        textAndCode(a, b)
        expect(held(a, b)).toEqual(both({ kind: null, code_header: null, content: 'print(3)   print(4)' }))
      }, writing(writer))
    })
  }
})

describe('a mention of a row given a kind on the other computer, which changes the name it goes by', () => {
  for (const [kind, text, before, after] of [
    // A formula goes by its name; a code block by its first line as written, which a plain row reads without its markup.
    [FORMULA_KIND, 'Ana =1+2', 'Ana =1+2', 'Ana'],
    [CODE_KIND, '*Ana* notes', 'Ana notes', '*Ana* notes'],
  ] as const) {
    for (const writer of ['a', 'b'] as const) {
      it(`made a ${kind}, the mention reads ${after} on both and in the files, ${writer} writing them`, async () => {
        await withDevices((a, b) => {
          updateBlock(a.ctx, PERSON, text, null)
          settled(a)
          exchange([a, b])
          expect(held(a, b, MENTION, 'content')).toEqual(both({ content: `Lunch with ${formatOrgLink(PERSON, before)}` }))
          setBlockKind(b.ctx, PERSON, kind)
          settled(b)
          exchange([a, b])
          expect(held(a, b, MENTION, 'content')).toEqual(both({ content: `Lunch with ${formatOrgLink(PERSON, after)}` }))
        }, writing(writer))
      })
    }
  }
})

describe('a mention of a row a merge leaves no code block with code on lines', () => {
  for (const [what, merge, line] of [
    [
      'a formula with the code',
      (a: Device, b: Device) => {
        codeAndFormula(a, b, FORMULA_KIND)
      },
      'print(1)   print(2)',
    ],
    ['a text with the later code', textAndCode, 'print(3)   print(4)'],
  ] as const) {
    for (const writer of ['a', 'b'] as const) {
      it(`${what}: the mention reads the line the text goes on, on both and in the files, ${writer} writing them`, async () => {
        await withDevices((a, b) => {
          const row = a.ctx.db.prepare('SELECT content, kind FROM blocks WHERE id = ?').get(WRITE) as { content: string; kind: string | null }
          updateBlock(a.ctx, MENTION, `See ${formatOrgLink(WRITE, blockLabel(row.content, row.kind))}`, null)
          settled(a)
          exchange([a, b])
          merge(a, b)
          expect(held(a, b, MENTION, 'content')).toEqual(both({ content: `See ${formatOrgLink(WRITE, line)}` }))
        }, writing(writer))
      })
    }
  }
})
