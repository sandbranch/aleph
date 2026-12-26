// The rows a returning file holds that Aleph no longer holds come back at
// their place in the file, and every other line stays as Aleph has it (#2019,
// docs/plans/returning-files.md, step 3).

import { dayBlockId } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { homeIdsNotIn, withReturning } from './returning.js'

const TOP = '#+title: 2026-10\n:PROPERTIES:\n:ID: month-top\n:END:\n'

/** A heading written in full, as the writer writes one. */
const h = (level: number, id: string, title: string, note = ''): string => `${'*'.repeat(level)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:END:\n${note}`

/** A placement line: a heading that is its link. */
const link = (level: number, id: string, label: string): string => `${'*'.repeat(level)} [[id:${id}][${label}]]\n`

const none = (): boolean => false
const back = (...ids: string[]): Set<string> => new Set(ids)

describe('withReturning', () => {
  it('puts a row back after its earlier sibling', () => {
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk') + h(2, 'b', 'Call the plumber') + h(2, 'c', 'Return the library books')
    const held = TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk') + h(2, 'c', 'Return the library books')
    expect(withReturning(held, file, back('b'), none)).toBe(file)
  })

  it('puts a row first under its parent when no earlier sibling is held', () => {
    // `x` moved to another file since: the result doesn't hold it.
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'x', 'Moved away') + h(2, 'a', 'Buy oat milk') + h(2, 'c', 'Return the library books')
    const held = TOP + h(1, 'p', 'Errands') + h(2, 'c', 'Return the library books')
    expect(withReturning(held, file, back('a'), none)).toBe(TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk') + h(2, 'c', 'Return the library books'))
  })

  it('brings a subtree of three levels back whole', () => {
    const subtree = h(2, 'a', 'Garden', 'A note on the garden\n') + h(3, 'a1', 'Beds') + h(4, 'a11', 'Plant the tulips')
    const file = TOP + h(1, 'p', 'Errands') + subtree + h(2, 'c', 'Return the library books')
    const held = TOP + h(1, 'p', 'Errands') + h(2, 'c', 'Return the library books')
    expect(withReturning(held, file, back('a', 'a1', 'a11'), none)).toBe(file)
  })

  it('puts a row whose parent lives elsewhere under the nearest held ancestor, at the place of the parent', () => {
    const file = TOP + h(1, 'g', 'Home tasks') + h(2, 'q', 'Hallway') + h(2, 'p', 'Kitchen') + h(3, 'r', 'Fix the tap') + h(2, 's', 'Bathroom')
    // `p` moved to another file since.
    const held = TOP + h(1, 'g', 'Home tasks') + h(2, 'q', 'Hallway') + h(2, 's', 'Bathroom')
    expect(withReturning(held, file, back('r'), none)).toBe(
      TOP + h(1, 'g', 'Home tasks') + h(2, 'q', 'Hallway') + h(2, 'r', 'Fix the tap') + h(2, 's', 'Bathroom'),
    )
  })

  it('puts a row with no held ancestor at the top, after its earlier top-level sibling', () => {
    const file = TOP + h(1, 'a', 'Morning') + h(1, 'b', 'Afternoon') + h(1, 'c', 'Evening')
    const held = TOP + h(1, 'a', 'Morning') + h(1, 'c', 'Evening')
    expect(withReturning(held, file, back('b'), none)).toBe(file)

    // Its parent lives elsewhere and no ancestor is held: it takes the parent's place, at the top's level.
    const deeper = TOP + h(1, 'a', 'Morning') + h(1, 'p', 'Kitchen') + h(2, 'r', 'Fix the tap') + h(1, 'c', 'Evening')
    expect(withReturning(held, deeper, back('r'), none)).toBe(TOP + h(1, 'a', 'Morning') + h(1, 'r', 'Fix the tap') + h(1, 'c', 'Evening'))
  })

  it('leaves a live row inside a returning subtree out, and puts its own returning row under the returning one', () => {
    // `l` lives elsewhere since; `c`, under it in the file, was deleted with `r`.
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'r', 'Garden') + h(3, 'l', 'Mow the lawn') + h(4, 'c', 'Buy petrol') + h(3, 's', 'Water the plants')
    const held = TOP + h(1, 'p', 'Errands')
    expect(withReturning(held, file, back('r', 'c', 's'), none)).toBe(
      TOP + h(1, 'p', 'Errands') + h(2, 'r', 'Garden') + h(3, 'c', 'Buy petrol') + h(3, 's', 'Water the plants'),
    )
  })

  it('moves the levels down and up', () => {
    // Down: the page moved under another since, one level deeper.
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'r', 'Garden') + h(3, 'r1', 'Water the plants')
    const deeper = TOP + h(1, 'x', 'This week') + h(2, 'p', 'Errands')
    expect(withReturning(deeper, file, back('r', 'r1'), none)).toBe(deeper + h(3, 'r', 'Garden') + h(4, 'r1', 'Water the plants'))

    // Up: its parent lives elsewhere, and its grandparent is held.
    const nested = TOP + h(1, 'g', 'Home tasks') + h(2, 'p', 'Kitchen') + h(3, 'r', 'Fix the tap') + h(4, 'r1', 'Buy a washer')
    const held = TOP + h(1, 'g', 'Home tasks')
    expect(withReturning(held, nested, back('r', 'r1'), none)).toBe(held + h(2, 'r', 'Fix the tap') + h(3, 'r1', 'Buy a washer'))
  })

  it('keeps every line of the held text, its preamble included, outside the lines it inserts', () => {
    const preamble = '#+title: 2026-10\n#+startup: overview\n:PROPERTIES:\n:ID: month-top\n:END:\nA line before any heading\n'
    const kept = h(1, 'p', 'Errands', 'A note written in Aleph since\n') + h(2, 'a', 'Buy oat milk and bread')
    const later = h(2, 'c', 'Return the library books', 'Due on Friday\n')
    const held = preamble + kept + later
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk') + h(2, 'b', 'Call the plumber', 'After nine\n') + h(2, 'c', 'Return the library books')
    const out = withReturning(held, file, back('b'), none)
    const inserted = h(2, 'b', 'Call the plumber', 'After nine\n')
    expect(out).toBe(preamble + kept + inserted + later)
    expect(out.replace(inserted, '')).toBe(held)
  })

  it('keeps a placement line that names a held or a returning row, and drops one that names neither', () => {
    const file =
      TOP +
      h(1, 'p', 'Errands') +
      h(2, 'r', 'Garden') +
      link(3, 'a', 'Buy oat milk') +
      link(3, 'b', 'Call the plumber') +
      link(3, 'z', 'Gone for good') +
      h(2, 'a', 'Buy oat milk') +
      h(2, 'b', 'Call the plumber')
    const held = TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk')
    const live = (id: string): boolean => id === 'a'
    expect(withReturning(held, file, back('r', 'b'), live)).toBe(
      TOP +
        h(1, 'p', 'Errands') +
        h(2, 'r', 'Garden') +
        link(3, 'a', 'Buy oat milk') +
        link(3, 'b', 'Call the plumber') +
        h(2, 'a', 'Buy oat milk') +
        h(2, 'b', 'Call the plumber'),
    )
  })

  it('reads a Calendar day written bare as a home heading', () => {
    const day = dayBlockId(2026, 10, 21)
    const file =
      '#+title: 2026\n* 2026-10 October\n** 2026-10-20 Tuesday\n*** Buy oat milk\n:PROPERTIES:\n:ID: a\n:END:\n** 2026-10-21 Wednesday\n*** Call the plumber\n:PROPERTIES:\n:ID: b\n:END:\n'
    const held = '#+title: 2026\n* 2026-10 October\n** 2026-10-20 Tuesday\n*** Buy oat milk\n:PROPERTIES:\n:ID: a\n:END:\n'
    expect(withReturning(held, file, back(day, 'b'), none)).toBe(file)
  })

  it('brings a Properties outline back only with the row it sits under', () => {
    const fields = '*** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n**** priority\n***** [[id:v][high]]\n'
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'r', 'Call the plumber') + fields + h(2, 'c', 'Return the library books')
    const held = TOP + h(1, 'p', 'Errands') + h(2, 'c', 'Return the library books')
    // With its row, the outline comes back whole.
    expect(withReturning(held, file, back('r'), none)).toBe(file)
    // A value's line keys nothing, so naming its target brings nothing back alone.
    expect(withReturning(held, file, back('v'), none)).toBe(held)
  })

  it('gives the held text itself when nothing comes back', () => {
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk')
    const held = TOP + h(1, 'p', 'Errands')
    expect(withReturning(held, file, back(), none)).toBe(held)
    expect(withReturning(held, file, back('not-in-the-file'), none)).toBe(held)
  })

  it('never writes a row twice: one the held text holds is not grafted again', () => {
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk')
    const held = TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk and bread')
    expect(withReturning(held, file, back('a'), none)).toBe(held)
  })

  it("takes the file's top when the held text is empty", () => {
    const file = TOP + h(1, 'p', 'Errands') + h(2, 'a', 'Buy oat milk')
    expect(withReturning('', file, back('p', 'a'), none)).toBe(file)
  })

  it('starts a line of its own after a held text whose last line has no newline', () => {
    const file = TOP + h(1, 'p', 'Errands') + h(1, 'q', 'Garden')
    const held = TOP + h(1, 'p', 'Errands', 'No newline at the end')
    expect(withReturning(held, file, back('q'), none)).toBe(`${held}\n${h(1, 'q', 'Garden')}`)
  })
})

describe('homeIdsNotIn', () => {
  it('leaves out placement lines, reports a bare day, and keeps the file order', () => {
    const day = dayBlockId(2026, 10, 21)
    const file = `#+title: 2026\n* 2026-10 October\n** 2026-10-21 Wednesday\n${h(3, 'b', 'Call the plumber')}${link(3, 'z', 'A link')}${h(3, 'a', 'Buy oat milk')}`
    const held = '#+title: 2026\n* 2026-10 October\n' + h(2, 'a', 'Buy oat milk')
    expect(homeIdsNotIn(file, held)).toEqual([day, 'b'])
  })
})
