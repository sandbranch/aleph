// A node's icon read by id (macedotavares/aleph-backlog#1868): a name renders
// again when its own node's icon changes, and for no other node's.

import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { publishNodeIcons, useNodeIcon } from './NodeIconsContext.js'
import { nodeIconMark } from '../components/NodeIcon.js'

const renders = new Map<string, number>()

function Name({ id }: { id: string }) {
  renders.set(id, (renders.get(id) ?? 0) + 1)
  return <span data-testid={id}>{nodeIconMark(useNodeIcon(id))}</span>
}

afterEach(() => {
  cleanup()
  renders.clear()
  act(() => {
    publishNodeIcons(new Map())
  })
})

describe('useNodeIcon', () => {
  it('draws a node its icon, and nothing for a node with none', () => {
    act(() => {
      publishNodeIcons(new Map([['a', '🌱']]))
    })
    render(
      <>
        <Name id="a" />
        <Name id="b" />
      </>,
    )
    expect(screen.getByTestId('a').querySelector('.node-icon')?.textContent).toBe('🌱')
    expect(screen.getByTestId('b').querySelector('.node-icon')).toBeNull()
  })

  it('renders again the name whose icon changed, and no other', () => {
    act(() => {
      publishNodeIcons(new Map([['a', '🌱']]))
    })
    render(
      <>
        <Name id="a" />
        <Name id="b" />
      </>,
    )
    expect(renders.get('a')).toBe(1)
    expect(renders.get('b')).toBe(1)
    act(() => {
      publishNodeIcons(new Map([['a', '🌻']]))
    })
    expect(screen.getByTestId('a').textContent).toBe('🌻')
    expect(renders.get('a')).toBe(2)
    expect(renders.get('b')).toBe(1)
  })

  it('keeps the same map, and renders nothing again, when a fetch brings the same icons', () => {
    let held: ReadonlyMap<string, string> = new Map()
    act(() => {
      held = publishNodeIcons(new Map([['a', '🌱']]))
    })
    render(<Name id="a" />)
    let again: ReadonlyMap<string, string> = new Map()
    act(() => {
      again = publishNodeIcons(new Map([['a', '🌱']]))
    })
    expect(again).toBe(held)
    expect(renders.get('a')).toBe(1)
  })
})
