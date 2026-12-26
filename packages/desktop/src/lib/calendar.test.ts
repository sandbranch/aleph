// A calendar row's label (`formatBlockLabel`): a day names its year where the
// year is another, and a link's label never does, since the link draws a
// day's year after it (lib/day-years.ts, backlog #1514). Every example is invented.

import { describe, expect, it } from 'vitest'
import { DAYS_BLOCK_ID } from '@aleph/shared'
import { formatBlockLabel, pageDepth } from './calendar.js'

const UNDER_A_MONTH = [
  { blockId: 'root', content: 'Root' },
  { blockId: DAYS_BLOCK_ID, content: 'Calendar' },
  { blockId: 'y', content: '2012' },
  { blockId: 'm', content: '2012-12 December' },
]

describe('formatBlockLabel', () => {
  it('names a day of another year with its year', () => {
    expect(formatBlockLabel('2012-12-27 Thursday', UNDER_A_MONTH)).toBe('Thursday, 27 December 2012')
  })

  it('names it without its year for a link', () => {
    expect(formatBlockLabel('2012-12-27 Thursday', UNDER_A_MONTH, 'never')).toBe('Thursday, 27 December')
  })
})

describe('pageDepth', () => {
  it.each([
    ['the root’s own page', DAYS_BLOCK_ID, [], 0],
    ['a year', 'y', [DAYS_BLOCK_ID], 1],
    ['a month', 'm', [DAYS_BLOCK_ID, 'y'], 2],
    ['a day', 'd', [DAYS_BLOCK_ID, 'y', 'm'], 3],
    ['a node inside a day', 'n', [DAYS_BLOCK_ID, 'y', 'm', 'd'], 4],
  ])('counts %s, whether or not the stack holds the root', (_name, page, stack, depth) => {
    expect(pageDepth(page, stack, DAYS_BLOCK_ID)).toBe(depth)
    expect(
      pageDepth(
        page,
        stack.filter((id) => id !== DAYS_BLOCK_ID),
        DAYS_BLOCK_ID,
      ),
    ).toBe(depth)
  })
})
