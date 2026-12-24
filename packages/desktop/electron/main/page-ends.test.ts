// A window's page process ending (backlog #1822): the first two ends within a
// minute load the page again, the third stops on the plain page, and the
// count starts over after it. The clock is the test's.

import { describe, expect, it } from 'vitest'
import { answerPageEnd, PAGE_ENDS_SPAN_MS, windowOfPage, type PageEndAnswer } from './page-ends.js'

/** The answers to ends at `times`, in order, from no ends before. */
function answers(times: number[]): PageEndAnswer[] {
  let ends: number[] = []
  return times.map((at) => {
    const next = answerPageEnd(ends, at)
    ends = next.ends
    return next.answer
  })
}

describe('answerPageEnd', () => {
  it('loads the page again at the first and second end, and stops at the third within a minute', () => {
    expect(answers([1_000, 2_000, 3_000])).toEqual(['reload', 'reload', 'stop'])
  })

  it('stops at the third end when the first was a moment under a minute before it', () => {
    expect(answers([0, 30_000, PAGE_ENDS_SPAN_MS - 1])).toEqual(['reload', 'reload', 'stop'])
  })

  it('forgets an end a minute old', () => {
    expect(answers([0, 30_000, PAGE_ENDS_SPAN_MS])).toEqual(['reload', 'reload', 'reload'])
    expect(answers([0, 50_000, 70_000, 130_000])).toEqual(['reload', 'reload', 'reload', 'reload'])
  })

  it('ends spread out over hours never stop', () => {
    expect(answers([0, 3_600_000, 7_200_000, 10_800_000])).toEqual(['reload', 'reload', 'reload', 'reload'])
  })

  it('counts from nothing after a stop, so Try again gets three ends of its own', () => {
    expect(answers([0, 1_000, 2_000, 3_000, 4_000, 5_000])).toEqual(['reload', 'reload', 'stop', 'reload', 'reload', 'stop'])
  })
})

describe('windowOfPage', () => {
  it('names the window by its page address’s hash', () => {
    expect(windowOfPage('file:///Applications/Aleph.app/Contents/Resources/app.asar/out/renderer/index.html')).toBe('main')
    expect(windowOfPage('http://localhost:5173/#window')).toBe('window')
    expect(windowOfPage('file:///app/out/renderer/index.html#capture')).toBe('capture')
    expect(windowOfPage('')).toBe('main')
  })
})
