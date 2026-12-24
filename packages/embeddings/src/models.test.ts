// The models S1 evaluated and the one Aleph ships (docs/plans/s1-semantic-evaluation.md).
// A stored vector names its model's id, so a change to the shipped model's id
// or size is a full re-index of every workspace: it is made here on purpose.

import { describe, expect, it } from 'vitest'
import { APP_MODEL, MODELS } from './models.js'

describe('the models', () => {
  it('each name their own build, a hub repository, an ONNX file in it, and a window', () => {
    const specs = Object.values(MODELS)
    expect(new Set(specs.map((m) => m.id)).size).toBe(specs.length)
    for (const m of specs) {
      expect(m.repo).toMatch(/^[\w.-]+\/[\w.-]+$/)
      expect(m.onnxFile).toMatch(/^onnx\/[\w.-]+\.onnx$/)
      expect(m.dimensions).toBeGreaterThan(0)
      expect(m.maxTokens).toBeGreaterThan(0)
    }
  })

  it('give e5 the query and passage marks its card asks for, and the others none', () => {
    expect(MODELS.e5Small.prefixes).toEqual({ query: 'query: ', document: 'passage: ' })
    for (const m of [MODELS.bekko, MODELS.granite97m, MODELS.granite311m]) expect(m.prefixes).toEqual({ query: '', document: '' })
  })

  it('ship granite97m, its id and size the ones the semantic index stores', () => {
    expect(APP_MODEL).toBe(MODELS.granite97m)
    expect([APP_MODEL.id, APP_MODEL.dimensions, APP_MODEL.pooling]).toEqual(['granite-embedding-97m-multilingual-r2@w8e4', 384, 'cls'])
  })
})
