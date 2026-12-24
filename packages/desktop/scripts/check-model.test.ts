import { describe, expect, it } from 'vitest'
import { MIN_SPREAD, NOTES, QUESTIONS, modelProblems } from './check-model.js'

/** Scores where each question's first answer stands `lead` above every other note. */
const answering = (lead = 0.2) => QUESTIONS.map(([, [answer]]) => NOTES.map((_, n) => (n === answer ? 0.7 + lead : 0.7)))

describe('check-model', () => {
  it('passes a model whose questions each find their note', () => {
    expect(modelProblems(answering())).toEqual([])
  })

  it('takes either tired note as the answer to "tired"', () => {
    const scores = answering()
    scores[0] = [0.7, 0.9, 0.7, 0.7, 0.7]
    expect(modelProblems(scores)).toEqual([])
  })

  it('names a model that gives every text the same vector, as the int8 file did on x64 without VNNI', () => {
    const collapsed = QUESTIONS.map(() => [0.9991, 0.9993, 0.999, 0.9992, 0.9994])
    const problems = modelProblems(collapsed)
    expect(problems).toHaveLength(QUESTIONS.length)
    expect(problems[0]).toMatch(/"tired": every note scores within 0\.000 of the others/u)
  })

  it('names a question whose closest note is the wrong one', () => {
    const scores = answering()
    scores[2] = [0.7, 0.7, 0.75, 0.7, 0.9]
    expect(modelProblems(scores)).toEqual(['"what to cook for dinner": closest is "Marcar consulta no dentista", not "Receita de bacalhau com natas"'])
  })

  it('draws the line for a spread at MIN_SPREAD', () => {
    expect(modelProblems(answering(MIN_SPREAD + 0.001))).toEqual([])
    expect(modelProblems(answering(MIN_SPREAD / 2))).toHaveLength(QUESTIONS.length)
  })
})
