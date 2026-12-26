import { describe, expect, it } from 'vitest'
import { runInThisContext } from 'node:vm'
import { dataHeap } from './data-heap.js'
import { letGo } from './let-go.js'

async function heapUsed(): Promise<number> {
  await letGo()
  await letGo()
  return process.memoryUsage().heapUsed
}

describe('dataHeap (backlog #2053)', () => {
  it('leaves out the bytecode of a thousand new functions that heapUsed counts', async () => {
    // The sources are made and held before the first reading: they are data,
    // and only what compiling and running them adds is measured.
    const sources = Array.from({ length: 1000 }, (_, i) => {
      const lines = Array.from({ length: 200 }, (_, k) => `x = (x * ${k + i} + ${k}) % 1000003; if (x > ${k * 7}) y += x; else y -= ${k};`)
      return `(function (x) { let y = 0; ${lines.join('\n')} return y })`
    })
    const data = await dataHeap()
    const used = await heapUsed()
    const held = sources.map((source, i) => {
      // why: `runInThisContext` compiles the held string itself; `new Function` would copy each source into a new string
      const f = runInThisContext(source) as (x: number) => number
      f(i)
      return f
    })
    const dataGrew = (await dataHeap()) - data
    const usedGrew = (await heapUsed()) - used
    expect(held).toHaveLength(1000)
    expect(usedGrew).toBeGreaterThan(8 * 1024 * 1024)
    expect(dataGrew).toBeLessThan(usedGrew / 5)
  })

  it('grows by about the size of the data held, on the heap and in array buffers', async () => {
    const before = await dataHeap()
    const numbers = Array.from({ length: 1_000_000 }, (_, i) => i + 0.5)
    const buffer = new ArrayBuffer(4 * 1024 * 1024)
    const grew = (await dataHeap()) - before
    const size = numbers.length * 8 + buffer.byteLength
    expect(grew).toBeGreaterThan(size * 0.9)
    expect(grew).toBeLessThan(size * 1.1)
  })
})
