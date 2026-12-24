// The reads a row makes as it mounts cross to the main process together, one
// round trip per tick (`BATCHED` in ./ipc.ts). Whether a row is a calendar
// block and a search node's stored query are two of them since backlog #1835:
// alone they took 37 of the 88 trips a launch onto the Notebook made.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { getSearchQuery, isCalendarBlock } from './ipc.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A bridge that answers every call with null and records how each crossed. */
function bridge() {
  const many: string[][] = []
  const alone: string[] = []
  vi.stubGlobal('aleph', {
    invoke: (channel: string) => {
      alone.push(channel)
      return Promise.resolve(null)
    },
    invokeMany: (calls: Array<[string, Record<string, unknown>]>) => {
      many.push(calls.map(([channel]) => channel))
      return Promise.resolve({ answers: calls.map(() => ({ ok: true, value: null })), upTo: null })
    },
  })
  return { many, alone }
}

describe('the reads a row makes as it mounts', () => {
  it("cross together, whether each row is a calendar block and each search node's query among them", async () => {
    const { many, alone } = bridge()
    await Promise.all([isCalendarBlock('a'), getSearchQuery('b'), isCalendarBlock('c'), getSearchQuery('d')])
    expect(alone).toEqual([])
    expect(many).toEqual([['is_calendar_block', 'get_search_query', 'is_calendar_block', 'get_search_query']])
  })
})
