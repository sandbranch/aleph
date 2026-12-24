// A field's heading and part-of switch per tag (docs/plans/inverse-by-tag.md),
// set on two devices before they meet (#1940). The field's drawer writes the
// tags with a heading of their own first (`:INVERSE_FOR:`), then those with a
// switch alone (`:PART_OF_FOR:`), and a load numbers them in that order, as
// the gesture numbers them on the device that makes it. Each device numbered
// its own row first, so the merge held two rows at one number, and the index
// that took it ordered them by the tag's name: a switch alone could stand
// before a heading, which a load of the files then read the other way round.

import { describe, expect, it } from 'vitest'
import type { TagFieldSettingPatch } from '@aleph/shared'
import { setTagFieldSetting } from '../services/tag-field-settings.js'
import { STATUS } from '../../../test-support/writer-workspace.js'
import { exchange, loadsAsSaved, same, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { differences, documentState, indexState } from './test-support.js'

/** The field's tags as `d`'s index numbers them. */
const order = (d: Device): string[] =>
  d.ctx.db.prepare('SELECT tag FROM tag_field_settings WHERE property_id = ? ORDER BY position, tag').pluck().all(STATUS) as string[]

describe('a field set apart on a tag on each of two devices (#1940)', () => {
  const cases: Array<[name: string, onA: TagFieldSettingPatch, onB: TagFieldSettingPatch, want: string[]]> = [
    // The heading first, whatever the names' order.
    ['a switch alone on one, a heading on the other', { partOf: true }, { inverseName: 'Meetings' }, ['note', 'idea']],
    // Two headings: by the tag's name, as the merge first numbered them.
    ['a heading on each', { inverseName: 'Ideas' }, { inverseName: 'Meetings' }, ['idea', 'note']],
  ]
  it.each(cases)('numbers the tags as a load of the files does: %s', async (_name, onA, onB, want) => {
    await withDevices((a, b) => {
      setTagFieldSetting(a.ctx, STATUS, 'idea', onA)
      settled(a)
      setTagFieldSetting(b.ctx, STATUS, 'note', onB)
      settled(b)
      exchange([a, b])
      same(a, b, 'after the merge')
      for (const d of [a, b]) {
        expect(order(d)).toEqual(want)
        expect(loadsAsSaved(d.ctx.db)).toEqual([])
        // The document takes the numbers, so a computer joining from it reads them too.
        expect(differences(documentState(d.doc.store), indexState(d.ctx.db))).toEqual([])
      }
    })
  })
})
