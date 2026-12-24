// The edited times a window heard apart from their rows (#1910, `lib/edited-times.ts`): a landing keeps the time the
// last change set carried for a node, whatever its value, and tells only those showing a node whose time moved. A
// node whose row the landing reads again carries its time itself, and a reload of everything empties the store.
import { beforeEach, describe, expect, it } from 'vitest'
import { editedAtOf, landEdited, subscribeEdited } from './edited-times.js'

const landing = (edited: Array<[string, number]>, blocks: string[] = [], all = false) => ({ edited: new Map(edited), blocks: new Set(blocks), all })

beforeEach(() => {
  landEdited(landing([], [], true))
})

describe('the edited times heard apart from their rows', () => {
  it('keeps each node’s time, and tells only those showing a node whose time moved', () => {
    const heard: string[] = []
    const stopA = subscribeEdited('node-a', () => heard.push('a'))
    const stopB = subscribeEdited('node-b', () => heard.push('b'))
    expect(editedAtOf('node-a')).toBeUndefined()
    landEdited(landing([['node-a', 5000]]))
    expect(editedAtOf('node-a')).toBe(5000)
    expect(heard).toEqual(['a'])
    // The same time said again moves nothing.
    landEdited(landing([['node-a', 5000]]))
    expect(heard).toEqual(['a'])
    stopA()
    landEdited(
      landing([
        ['node-a', 6000],
        ['node-b', 7000],
      ]),
    )
    expect(heard).toEqual(['a', 'b'])
    expect(editedAtOf('node-a')).toBe(6000)
    stopB()
  })

  it('keeps a time that moved backwards, as a History restore or a take with an older time says it', () => {
    const heard: string[] = []
    const stop = subscribeEdited('node-a', () => heard.push('a'))
    landEdited(landing([['node-a', 9000]]))
    landEdited(landing([['node-a', 4000]]))
    expect(editedAtOf('node-a')).toBe(4000)
    expect(heard).toEqual(['a', 'a'])
    stop()
  })

  it('drops the time of a node whose row the landing reads again, and tells no one: the row carries its time', () => {
    const heard: string[] = []
    const stop = subscribeEdited('node-a', () => heard.push('a'))
    landEdited(landing([['node-a', 5000]]))
    landEdited(landing([], ['node-a']))
    expect(editedAtOf('node-a')).toBeUndefined()
    expect(heard).toEqual(['a'])
    // A time named in the same landing as the row is read: the row's read is the later, so nothing is kept.
    landEdited(landing([['node-a', 6000]], ['node-a']))
    expect(editedAtOf('node-a')).toBeUndefined()
    stop()
  })

  it('empties when the workspace reloads whole, so it cannot grow across sessions', () => {
    landEdited(landing([['node-a', 5000]]))
    landEdited(landing([['node-b', 6000]]))
    landEdited(landing([], [], true))
    expect(editedAtOf('node-a')).toBeUndefined()
    expect(editedAtOf('node-b')).toBeUndefined()
  })
})
