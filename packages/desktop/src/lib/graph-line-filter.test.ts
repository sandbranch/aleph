// The lines the Graph's card leaves out, kept with the graph
// (docs/plans/graph-line-names.md): read whole as the filter changes, then
// line by line as change sets land, and nothing read with nothing left out.

import { describe, expect, it } from 'vitest'
import { lineHidden, type GraphLine, type GraphLineFilter, type GraphLinesWhole } from '@aleph/shared'
import { LineFilter } from './graph-line-filter.js'
import { GraphLines } from './graph-lines.js'

const line = (linked: boolean, ...ids: string[]): GraphLine => ({ fields: ids.map((id) => ({ id, name: id, inverse: null })), linked })

/** A graph of lines by slot, its reads counted, and a filter over it. */
function graph(lines: Map<number, GraphLine>) {
  const calls = { whole: 0, lines: [] as number[][] }
  let hidden: number[] = []
  let gate: Promise<void> = Promise.resolve()
  const store = new GraphLines((slots) => {
    calls.lines.push(slots)
    return Promise.resolve({ slots, lines: slots.map((s) => lines.get(s) ?? null) })
  })
  const whole = async (filter: GraphLineFilter): Promise<GraphLinesWhole> => {
    calls.whole++
    const off = new Set(filter.fields)
    const out = [...lines]
      .filter(([, l]) =>
        lineHidden(
          l.fields.map((f) => f.id),
          l.linked,
          off,
          filter.properties,
        ),
      )
      .map(([slot]) => slot)
    await gate
    return { fields: [], hidden: out, gone: [] }
  }
  const filter = new LineFilter(
    store,
    whole,
    (next) => (hidden = [...next].sort((a, b) => a - b)),
    () => undefined,
  )
  filter.watch()
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  return {
    calls,
    store,
    filter,
    settle,
    hidden: () => hidden,
    hold: () => {
      let open = () => {}
      gate = new Promise((resolve) => (open = resolve))
      return () => {
        gate = Promise.resolve()
        open()
      }
    },
  }
}

const LINES = () =>
  new Map([
    [0, line(false, 'company')],
    [1, line(false, 'company', 'client')],
    [2, line(true, 'company')],
    [3, line(true)],
  ])

describe('LineFilter', () => {
  it('hides by the fields unticked and Show properties, never a link’s line, and reads nothing with nothing left out', async () => {
    const g = graph(LINES())
    g.filter.set(new Set(), true)
    g.store.changed([0])
    await g.settle()
    expect(g.calls).toEqual({ whole: 0, lines: [] })
    g.filter.set(new Set(['company']), true)
    await g.settle()
    expect(g.hidden()).toEqual([0])
    g.filter.set(new Set(['company']), false)
    await g.settle()
    expect(g.hidden()).toEqual([0, 1])
    // On again, the ticks are as they were.
    g.filter.set(new Set(['company']), true)
    await g.settle()
    expect(g.hidden()).toEqual([0])
    g.filter.set(new Set(), true)
    expect(g.hidden()).toEqual([])
  })

  it('follows a write by the lines it names, a line gone and one new', async () => {
    const lines = LINES()
    const g = graph(lines)
    g.filter.set(new Set(['company']), true)
    await g.settle()
    lines.set(0, line(false, 'company', 'author'))
    lines.set(5, line(false, 'company'))
    g.store.forget([0, 5])
    g.store.changed([0, 5])
    await g.settle()
    expect(g.hidden()).toEqual([5])
    lines.delete(5)
    g.store.forget([5])
    g.store.changed([5])
    await g.settle()
    expect(g.hidden()).toEqual([])
    expect(g.calls.whole).toBe(1)
  })

  it('reads again what changed while the whole read was out, and drops an answer a later one took the place of', async () => {
    const lines = LINES()
    const g = graph(lines)
    const open = g.hold()
    g.filter.set(new Set(['company']), true)
    // The answer leaves with the old line; the write lands before it.
    lines.set(0, line(false, 'author'))
    g.store.changed([0])
    open()
    await g.settle()
    expect(g.hidden()).toEqual([])
    const late = g.hold()
    g.filter.set(new Set(['author']), true)
    g.filter.set(new Set(), true)
    late()
    await g.settle()
    expect(g.hidden()).toEqual([])
  })

  it('reads whole once every line may have changed', async () => {
    const lines = LINES()
    const g = graph(lines)
    g.filter.set(new Set(['client']), true)
    await g.settle()
    expect(g.hidden()).toEqual([])
    lines.set(1, line(false, 'client'))
    g.store.forgetAll()
    await g.settle()
    expect(g.hidden()).toEqual([1])
    expect(g.calls.whole).toBe(2)
  })
})
