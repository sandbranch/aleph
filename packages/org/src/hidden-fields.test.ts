// `:HIDDEN:` on a block (docs/plans/p3-tag-changes-without-a-row-per-block.md):
// a reserved drawer key holding the drawer keys of the tag fields × took off
// the block, read into `hiddenKeys`, written after `:REQUIRED:` and before
// the value lines.

import { describe, expect, it } from 'vitest'
import { hostTimeZone } from '@aleph/shared'
import { parse as parseIn } from './parse.js'
import { serialize } from './serialize.js'
import { emptySerializeData } from './serialize-types.js'
import { DAYS_BLOCK_ID, ROOT_BLOCK_ID } from './types.js'

/** The Mac's zone: the times these tests write and read are its. */
const ZONE = hostTimeZone()
const parse = (text: string) => parseIn(text, ZONE)

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const DEF = 'dd000000-0000-4000-a000-000000000001'
const STAMP = '[2026-10-05 Mon 12:00]'

describe(':HIDDEN: on a block', () => {
  it('parses into hiddenKeys and stays out of the properties', () => {
    const [block] = parse(
      `* A task  :task:\n:PROPERTIES:\n:ID: ${NOTE}\n:CREATED: ${STAMP}\n:HIDDEN: status due@${DEF}\n:priority: high\n:END:\n`,
    )
    expect(block).toMatchObject({ hiddenKeys: ['status', `due@${DEF}`], properties: [['priority', 'high']] })
  })

  it('a lower-case key is a user property', () => {
    const [block] = parse(`* a\n:PROPERTIES:\n:ID: a\n:hidden: yes\n:END:\n`)
    expect(block).toMatchObject({ hiddenKeys: [], properties: [['hidden', 'yes']] })
  })

  it('serializes in the drawer, the values in the Properties outline after it', () => {
    const data = emptySerializeData(ZONE)
    const at = new Date(2026, 9, 5, 12, 0).getTime()
    data.blocks.set(ROOT_BLOCK_ID, ['Root', at])
    data.blocks.set(NOTE, ['A task', at])
    data.children.set(ROOT_BLOCK_ID, [NOTE])
    data.tags.set(NOTE, ['task'])
    data.hiddenFields.set(NOTE, ['status', 'due'])
    data.propertyValues.set(NOTE, [{ property: null, name: 'priority', values: [['high', null]] }])
    expect(serialize(data)).toContain(
      `** A task  :task:\n:PROPERTIES:\n:ID: ${NOTE}\n:CREATED: ${STAMP}\n:HIDDEN: status due\n:END:\n` +
        '*** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n**** priority\n***** high\n',
    )
  })

  it('keeps a calendar day that holds one', () => {
    const data = emptySerializeData(ZONE)
    const at = new Date(2026, 9, 5, 12, 0).getTime()
    const [year, month, day] = ['yy', 'mm', 'dd']
    data.blocks.set(ROOT_BLOCK_ID, ['Root', at])
    data.blocks.set(DAYS_BLOCK_ID, ['Calendar', at])
    data.blocks.set(year, ['2026', at])
    data.blocks.set(month, ['2026-10 October', at])
    data.blocks.set(day, ['2026-10-05 Monday', at])
    data.children.set(ROOT_BLOCK_ID, [DAYS_BLOCK_ID])
    data.children.set(DAYS_BLOCK_ID, [year])
    data.children.set(year, [month])
    data.children.set(month, [day])
    expect(serialize(data)).not.toContain(':ID: dd')
    data.hiddenFields.set(day, ['status'])
    expect(serialize(data)).toContain(':ID: dd\n')
  })
})
