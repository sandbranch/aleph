// Removing a field's value takes one path, whatever the window has read of it
// (backlog #2000). A value's row can ask for a value the read of its fields
// doesn't hold yet: one set a moment ago, or by another computer. Before, the
// hook and the rows' selection removed such a value bare, with no undo step
// and no rule for its node, so a node the field alone held, with rows, was
// left with no place, and the next open dropped it with its rows.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { present, type BlockProperty, type FieldAddress } from '@aleph/shared'
import { DataVersionProvider } from '../contexts/DataVersion.js'
import { historyStore } from '../services/history/history-store.js'
import { setRawForRecord } from '../services/history/record.js'
import { recordingService } from '../../test-support/recording-service.js'
import { primeBlockProperties, useBlockProperties } from './useBlockProperties.js'

const FIELD: FieldAddress = { id: 'row', blockId: 'holder', propertyId: 'prop' }

// The read holds no value yet: the one removed was set after it. A test can
// answer a block's read itself.
const reads = vi.hoisted(() => ({ answer: null as null | ((blockId: string) => Promise<unknown[]>) }))

vi.mock('../services/local-data-service.js', () => {
  const read = { getBlockProperties: (blockId: string) => reads.answer?.(blockId) ?? Promise.resolve([]) }
  return { localDataService: read, rawLocalDataService: read }
})

afterEach(() => {
  historyStore.clear()
  reads.answer = null
})

function setup() {
  // The main process, as the recorded removal and the undo reach it.
  const main = recordingService((method) => {
    if (method === 'removePropertyValue') return { removed: { field: FIELD, value: 'Wren', refBlockId: 'node' }, trashed: 'node' }
    if (method === 'restoreRemovedValue') return { id: 'back' }
    return undefined
  })
  setRawForRecord(main.service)
  historyStore.setRawService(main.service)
  let hook: ReturnType<typeof useBlockProperties> | null = null
  function Probe() {
    hook = useBlockProperties('holder')
    return null
  }
  render(
    <DataVersionProvider>
      <Probe />
    </DataVersionProvider>,
  )
  return { hook: () => present(hook), calls: main.calls }
}

describe('a value removed that the read of its fields lacks', () => {
  it('goes by the user’s rule for its node, and the undo writes it back with its node out of the Trash', async () => {
    const { hook, calls } = setup()
    await act(async () => {
      await hook().removeValue('unread', 'row')
    })
    expect(calls).toEqual([{ method: 'removePropertyValue', args: ['unread', true] }])
    await act(async () => {
      await historyStore.undo()
    })
    expect(calls.slice(1)).toEqual([{ method: 'restoreRemovedValue', args: [FIELD, 'Wren', 'node', 'node'] }])
  })
})

describe('fields read ahead of their page', () => {
  it('stay with every reader when another reader’s read answers first', async () => {
    const asked: Array<() => void> = []
    const fieldsOf = (blockId: string): BlockProperty[] => [
      {
        id: `row-${blockId}`,
        blockId,
        propertyId: 'prop',
        key: 'status',
        propertyType: 'free',
        propertyMulti: false,
        propertyValuesMode: 'freeform',
        propertySuggestSaved: false,
        propertySourceTag: null,
        propertyHasSource: false,
        propertySetBy: null,
        propertyDateShow: 'day',
        source: 'adhoc',
        fromTag: null,
        values: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    reads.answer = (blockId) =>
      new Promise((resolve) =>
        asked.push(() => {
          resolve(fieldsOf(blockId))
        }),
      )
    const answer = async (index: number) => {
      await act(async () => {
        present(asked[index])()
        await Promise.resolve()
      })
    }
    const shown: Record<string, Array<string | undefined>> = { first: [], second: [] }
    function Reader({ name, id }: { name: 'first' | 'second'; id: string; tick: number }) {
      const { properties } = useBlockProperties(id)
      present(shown[name]).push(properties[0]?.blockId)
      return null
    }
    const page = (id: string, tick: number) => (
      <DataVersionProvider>
        <Reader name="first" id={id} tick={tick} />
        <Reader name="second" id={id} tick={tick} />
      </DataVersionProvider>
    )
    const view = render(page('home', 0))
    await answer(0)
    await answer(1)

    primeBlockProperties('search', fieldsOf('search'))
    view.rerender(page('search', 0))
    expect([shown['first']?.at(-1), shown['second']?.at(-1)]).toEqual(['search', 'search'])

    // The first reader's read answers; the second's is still out when the page draws again.
    const before = present(shown['second']).length
    await answer(2)
    view.rerender(page('search', 1))
    expect(present(shown['second']).slice(before)).not.toContain(undefined)
    expect(shown['second']?.at(-1)).toBe('search')
  })
})

/** The source files under `dir`, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => join(dir, f))
}

describe('every removal of a value in the window', () => {
  it('goes through the recorded removal: no component or hook calls the bare one', () => {
    const src = join(import.meta.dirname, '..')
    const bare = [...sources(join(src, 'components')), ...sources(join(src, 'hooks'))].filter((f) => readFileSync(f, 'utf8').includes('.removePropertyValue('))
    expect(bare.map((f) => f.slice(src.length + 1))).toEqual([])
  })
})
