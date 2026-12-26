import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { vectorProblems, type SignedBlockVectors } from '@aleph/identity'
import { describe, expect, it } from 'vitest'

// The vectors of the published format, read by the desktop's code: the same file `@aleph/identity` holds
// itself to (docs/formats/signed-block.md).
const vectors = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../shared/fixtures/signed-block-vectors.json'), 'utf8')) as SignedBlockVectors

describe('the signed block vectors', () => {
  it('hold in the desktop', () => {
    expect(vectorProblems(vectors)).toEqual([])
  })

  it('hold more than 40 cases, so that an empty file cannot pass', () => {
    const names = [vectors.canonical, vectors.blocks, vectors.changes, vectors.profiles].flat().map((vector) => vector.name)
    expect(names.length).toBeGreaterThan(40)
  })
})
