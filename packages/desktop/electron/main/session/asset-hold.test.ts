// When this computer may tell which attachments nothing names (backlog #1353): only the one that writes
// the folder's files, in step with the others, with no computer's document apart from the workspace's.

import { describe, expect, it } from 'vitest'
import { assetHold } from './asset-hold.js'

/** This computer's document beside one other, whose facts name `seed`. */
const doc = (inStep: boolean, seed = '11') => ({
  inStep: () => inStep,
  lineage: () => ({ seed: '11', at: 0 }),
  folder: {
    others: () => ['b'],
    readDevice: () => ({ name: 'b', kind: 'desktop' as const, seed }),
    hasFacts: () => true,
    logs: () => [],
    logHead: () => ({ folded: false, seed }),
  },
  store: { heard: () => undefined },
})

describe('assetHold', () => {
  it('holds nothing for the writer in step', () => {
    expect(assetHold({ writing: true, apart: false }, doc(true))).toBeNull()
    expect(assetHold({ writing: true, apart: false }, null)).toBeNull()
  })

  it('holds a computer that does not write the files', () => {
    expect(assetHold({ writing: false, apart: false }, doc(true))).toBe('not-writer')
    expect(assetHold({ writing: false, apart: true }, doc(false))).toBe('not-writer')
  })

  it('holds the writer while it has logs to take, or while its document is apart', () => {
    expect(assetHold({ writing: true, apart: false }, doc(false))).toBe('not-in-step')
    expect(assetHold({ writing: true, apart: true }, doc(true))).toBe('not-in-step')
  })

  it('holds the writer while another computer is apart, after the reasons of its own (#1952)', () => {
    expect(assetHold({ writing: true, apart: false }, doc(true, '22'))).toBe('other-apart')
    expect(assetHold({ writing: true, apart: false }, doc(false, '22'))).toBe('not-in-step')
    expect(assetHold({ writing: false, apart: false }, doc(true, '22'))).toBe('not-writer')
  })
})
