// The Graph's lines by edge slot (docs/plans/graph-line-names.md): a line is
// read again once its source is named, a slot another line took reads that
// line, and a line's words by the end it is read from.

import { describe, expect, it } from 'vitest'
import type { GraphLine } from '@aleph/shared'
import { GraphLines, lineName } from './graph-lines.js'

const field = (name: string, inverse: string | null = null) => ({ id: `id-${name}`, name, inverse })
const line = (...fields: Array<ReturnType<typeof field>>): GraphLine => ({ fields, linked: false })

/** A main process whose lines a test sets, and the slots it was asked. */
function main(lines: Map<number, GraphLine>) {
  const reads: number[][] = []
  const store = new GraphLines((slots) => {
    reads.push(slots)
    return Promise.resolve({ slots, lines: slots.map((s) => lines.get(s) ?? null) })
  })
  return { store, reads }
}

describe('GraphLines', () => {
  it('reads a line again once the node it leaves is named, and no other', async () => {
    const lines = new Map([
      [0, line(field('company'))],
      [1, line(field('author'))],
    ])
    const { store, reads } = main(lines)
    await store.want([0, 1])
    // A second field on the pair: the holder is named, the line's slot isn't.
    lines.set(0, line(field('company'), field('client')))
    const sources = [7, 8]
    store.forgetFrom(new Set([7]), (slot) => sources[slot] ?? -1)
    expect(store.line(0)).toBeUndefined()
    expect(store.line(1)).toBeDefined()
    await store.want([0, 1])
    expect(reads).toEqual([[0, 1], [0]])
    expect(store.line(0)?.fields.map((f) => f.name)).toEqual(['company', 'client'])
  })

  it('reads again a line whose source is named while its read is out', async () => {
    const lines = new Map([[0, line(field('company'))]])
    let answer = () => {}
    const reads: number[][] = []
    const store = new GraphLines((slots) => {
      reads.push(slots)
      const said = { slots, lines: slots.map((s) => lines.get(s) ?? null) }
      return reads.length > 1
        ? Promise.resolve(said)
        : new Promise(
            (resolve) =>
              (answer = () => {
                resolve(said)
              }),
          )
    })
    const wanted = store.want([0])
    await Promise.resolve()
    await Promise.resolve()
    lines.set(0, line(field('customer')))
    store.forgetFrom(new Set([7]), () => 7)
    answer()
    await wanted
    expect(store.line(0)?.fields[0]?.name).toBe('customer')
  })

  it('reads the line a slot holds now once another took it, and one empty as missing', async () => {
    const lines = new Map([[0, line(field('company'))]])
    const { store } = main(lines)
    await store.want([0, 5])
    expect(store.isMissing(5)).toBe(true)
    lines.set(0, line(field('author')))
    lines.set(5, line(field('site')))
    store.forget([0, 5])
    await store.want([0, 5])
    expect(store.line(0)?.fields[0]?.name).toBe('author')
    expect(store.line(5)?.fields[0]?.name).toBe('site')
  })
})

describe('lineName', () => {
  it('lists the fields, each by its other end’s name when read from there', () => {
    const both = line(field('company', 'Jobs'), field('client'))
    expect(lineName(both, false)).toBe('company, client')
    expect(lineName(both, true)).toBe('Jobs, client')
  })

  it('says a name two fields share once, and nothing for a link alone', () => {
    expect(lineName(line(field('company', 'Jobs'), field('client', 'Jobs')), true)).toBe('Jobs')
    expect(lineName({ fields: [], linked: true }, false)).toBe('')
  })
})
