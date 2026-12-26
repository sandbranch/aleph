// The heap a perf test's data holds, for the lines that hold bytes a row.
// `heapUsed` also counts V8's compiled code (bytecode and what it carries),
// and how much of it stays depends on how many collections ran: V8 flushes
// bytecode it hasn't run for a few of them. A change that makes less garbage
// runs fewer collections, keeps more bytecode, and moved `heapUsed` by 11
// bytes a row at 100,000 invoices while it held no more data (backlog #2053).
// In the V8 of Node 26, compiled code lives in the code and trusted spaces,
// apart from data, so the measure leaves those spaces out and adds array buffers.
import { getHeapSpaceStatistics } from 'node:v8'
import { letGo } from './let-go.js'

/** The spaces that hold compiled code: code, trusted, shared trusted, and the large objects of each. */
const CODE_SPACE = /^(code|trusted|shared_trusted)_(large_object_)?space$/

/**
 * The heap less compiled code, plus array buffers, after `collections` collections: two by default, since
 * one leaves garbage of the reads just made (a list read and dropped measured 150 bytes a row after one, none after two).
 */
export async function dataHeap(collections = 2): Promise<number> {
  for (let n = 0; n < collections; n++) await letGo()
  let bytes = 0
  for (const space of getHeapSpaceStatistics()) {
    if (!CODE_SPACE.test(space.space_name)) bytes += space.space_used_size
  }
  return bytes + process.memoryUsage().arrayBuffers
}
