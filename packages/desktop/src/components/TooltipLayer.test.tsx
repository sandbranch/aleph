// @vitest-environment jsdom
// The tooltip of a link to a formula (backlog #1493, design-system D26): asked
// for as it would show, "Value: …" with the value as the formula's row shows
// it. A link to any other node says nothing of its own, and nothing is read
// until the pointer rests.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { LinkedFormula } from '@aleph/shared'
import { readLinkFormula } from '../lib/formula-ipc.js'
import { TooltipLayer } from './TooltipLayer.js'

vi.mock('../lib/formula-ipc.js', () => ({ readLinkFormula: vi.fn() }))
vi.mock('../lib/workspace-settings.js', () => ({ workspaceSettings: () => ({ numbers: { decimalMark: ',', separator: ';' } }) }))

const read = vi.mocked(readLinkFormula)

const NODES: Record<string, LinkedFormula> = {
  sum: { content: 'Total =SUM(ABOVE)', kept: { value: { kind: 'number', value: 965.5 } } },
  broken: { content: '=1/0', kept: { value: { kind: 'error', code: '#DIV/0!', why: 'division-by-zero' } } },
  waiting: { content: '=SUM(ABOVE)', kept: { pending: true } },
  perNode: { content: '=[@Price]', kept: { value: { kind: 'error', code: '#REF!', why: 'per-node' } } },
}

beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset()
  read.mockImplementation(async (id) => NODES[id] ?? null)
  // A titled row of links, one to each node, and a plain place beside it.
  const row = document.createElement('p')
  row.title = 'The row'
  for (const id of [...Object.keys(NODES), 'plain']) {
    const pill = document.createElement('span')
    pill.className = 'inline-link'
    pill.dataset['linkId'] = id
    pill.textContent = id
    row.append(pill)
  }
  const away = document.createElement('span')
  away.id = 'away'
  document.body.append(row, away)
  render(<TooltipLayer />)
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const over = (selector: string) => {
  const el = document.querySelector(selector)
  if (el === null) throw new Error(`no ${selector}`)
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
  })
}
const link = (id: string) => `[data-link-id="${id}"]`
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const tip = () => document.querySelector('.app-tooltip')?.textContent ?? null

describe('a link’s tooltip', () => {
  it('reads nothing until the pointer rests on the link, then says its value in the workspace’s marks', async () => {
    over(link('sum'))
    await wait(500)
    expect(read).not.toHaveBeenCalled()
    await wait(200)
    expect(read).toHaveBeenCalledExactlyOnceWith('sum')
    expect(tip()).toBe('Value: 965,5')
  })

  it('says an error’s token and words, and … while pending', async () => {
    over(link('broken'))
    await wait(700)
    expect(tip()).toBe('Value: #DIV/0! This formula divides by zero.')
    over('#away')
    over(link('waiting'))
    await wait(700)
    expect(tip()).toBe('Value: …')
  })

  it('leaves the element around it to say its own for a node that is no formula, or one with no value of its own', async () => {
    for (const id of ['plain', 'perNode']) {
      over(link(id))
      await wait(700)
      expect(tip()).toBe('The row')
      over('#away')
    }
  })

  it('says nothing when the pointer has left before the answer', async () => {
    let answer: (formula: LinkedFormula | null) => void = () => {}
    read.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    over(link('sum'))
    await wait(700)
    over('#away')
    await act(async () => {
      answer(NODES['sum'] ?? null)
      await Promise.resolve()
    })
    expect(tip()).toBeNull()
  })
})
