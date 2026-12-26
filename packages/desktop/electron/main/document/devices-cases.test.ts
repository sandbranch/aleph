// The writer's fixed cases across two devices (W14 of the test audit): each
// case runs on one device; after each of its steps the other takes what it
// wrote, and the two documents and the two indexes read alike. The crossings
// themselves, and the walks, are devices.test.ts's.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { exchange, same, saveDevices, settled, withSavedDevices } from '../../../test-support/devices.js'

// The two devices every case starts from, set up once for the file (#1962); each case takes a copy of its own.
let pair = ''

beforeAll(async () => {
  pair = mkdtempSync(join(tmpdir(), 'aleph-devices-cases-pair-'))
  await saveDevices(pair)
})

afterAll(() => {
  rmSync(pair, { recursive: true, force: true })
})

// A device is seeded from the files Aleph saved, as a computer new to the workspace is. A case that starts from
// a row only the writer's own load makes has nothing to start from there, and is left out: the value block the
// director's children go under is made by that load alone.
const LEFT_OUT = ['after a value takes children, loses them, and is shared']

describe('the writer’s fixed cases, across two devices', () => {
  for (const [name, run] of SCENARIOS) {
    if (LEFT_OUT.some((start) => name.startsWith(start))) continue
    it(`after ${name}, the second device reads as the first`, async () => {
      await withSavedDevices(pair, (a, b) => {
        let crossed = 0
        run(a.ctx, (label) => {
          crossed++
          a.clock.now += 60_000
          settled(a)
          exchange([a, b])
          same(a, b, `after ${label}`)
        })
        // The case made steps, and each crossed to the other device.
        expect(crossed).toBeGreaterThan(0)
      })
    })
  }
})
