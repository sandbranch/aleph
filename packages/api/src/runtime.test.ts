// What the instance needs of its Node (the N3 plan's D34).

import { describe, expect, it } from 'vitest'
import { runtimeProblems } from './runtime.js'

describe('the Node an instance runs on', () => {
  it.each([
    ['24.0.0', '17.0'],
    ['24.23.0', '18.0'],
    ['26.1.0', '17.0'],
    ['26.1.0', '17.1'],
  ])('takes Node %s with Unicode %s', (node, unicode) => {
    expect(runtimeProblems({ node, unicode })).toEqual([])
  })

  it('takes the Node the tests run on', () => {
    expect(runtimeProblems(process.versions)).toEqual([])
  })

  it('refuses older Unicode data, and none, naming what is missing', () => {
    expect(runtimeProblems({ node: '24.0.0', unicode: '16.0' })).toEqual(['This Node has Unicode version 16.0, and the instance needs Unicode 17.0 or later.'])
    expect(runtimeProblems({ node: '24.0.0' })).toEqual(['This Node has Unicode none, and the instance needs Unicode 17.0 or later.'])
  })

  it('refuses Node 22, and says both things when both are missing', () => {
    expect(runtimeProblems({ node: '22.12.0', unicode: '17.0' })).toEqual(['This is Node 22.12.0, and the instance needs Node 24 or later.'])
    expect(runtimeProblems({ node: '22.12.0', unicode: '15.1' })).toHaveLength(2)
  })
})
