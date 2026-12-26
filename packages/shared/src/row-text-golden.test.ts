import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readingOf, styledReadingOf } from './row-text-golden.js'

const golden = JSON.parse(readFileSync(new URL('../fixtures/row-text-golden.json', import.meta.url), 'utf8')) as {
  texts: Array<[string, unknown]>
  styled: Array<[Array<string | [string]>, unknown]>
}

/** The cases whose reading, as JSON keeps it, is not the one held. */
const apart = <T>(cases: ReadonlyArray<[T, unknown]>, read: (c: T) => unknown): T[] =>
  cases.filter(([c, held]) => JSON.stringify(read(c)) !== JSON.stringify(held)).map(([c]) => c)

describe("what the row text's readers give (#2022)", () => {
  it('holds at least 2,000 cases', () => {
    expect(golden.texts.length + golden.styled.length).toBeGreaterThanOrEqual(2000)
  })

  it('reads every text as it was held', () => {
    expect(apart(golden.texts, readingOf)).toEqual([])
  })

  it('reads every list of segments as it was held', () => {
    expect(apart(golden.styled, styledReadingOf)).toEqual([])
  })
})
