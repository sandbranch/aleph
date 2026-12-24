// The window while a large write of your own lands (EA15d part 4,
// docs/plans/ea15d-waiting-screens.md, §4.2): the root is inert and every key
// and press is held back, except what reaches the pill, whose Cancel takes a
// press, and Esc, which is the Cancel. The window stays shut until the
// rollback ends.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import type { LongWriteKind, LongWriteProgress } from '@aleph/shared'

const service = vi.hoisted(() => ({
  heard: null as ((progress: LongWriteProgress) => void) | null,
  cancelLongWrite: vi.fn<(id: number) => Promise<boolean>>(),
}))
vi.mock('../services/local-data-service.js', () => ({
  localDataService: {
    onLongWrite: (callback: (progress: LongWriteProgress) => void) => {
      service.heard = callback
      return () => {
        service.heard = null
      }
    },
    cancelLongWrite: service.cancelLongWrite,
  },
}))

import { currentToast, dismissToast } from '../lib/toast.js'
import { pushOverlay } from '../lib/overlay-stack.js'
import { LongWriteGate } from './LongWriteGate.js'
import { ToastLayer } from './ToastLayer.js'

let now = 0
function root(): HTMLElement {
  const found = document.getElementById('root')
  if (found === null) throw new Error('no #root')
  return found
}
const pill = (): HTMLElement | null => document.querySelector('.toast')

/** The main process's word on write 1, heard at `at` ms. */
function hear(at: number, done: number, extra: Partial<LongWriteProgress> = {}, kind: LongWriteKind = 'untag'): void {
  now = at
  act(() => {
    service.heard?.({
      id: 1,
      kind,
      done,
      total: 400,
      ended: false,
      cancellable: kind !== 'outside' && kind !== 'device',
      blocking: kind !== 'device',
      ...extra,
    })
  })
}

/** A write of 400 nodes heard until it shows, 0.3 s in with seconds to go. */
function shown(kind: LongWriteKind = 'untag'): void {
  hear(1_000, 10, {}, kind)
  hear(1_300, 30, {}, kind)
  expect(root().hasAttribute('inert')).toBe(true)
}

/** A key or a press dispatched as the window gets it; true when the gate held it back. */
function heldBack(type: string, target: EventTarget, init: KeyboardEventInit = {}): boolean {
  const event = type.startsWith('key')
    ? new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
    : new MouseEvent(type, { bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  service.cancelLongWrite.mockReset()
  service.cancelLongWrite.mockResolvedValue(true)
  const div = document.createElement('div')
  div.id = 'root'
  document.body.appendChild(div)
})

afterEach(() => {
  const left = currentToast()
  act(() => {
    if (left !== null) dismissToast(left.id)
  })
  document.getElementById('root')?.remove()
  vi.restoreAllMocks()
})

describe('LongWriteGate, a large write cancelled', () => {
  it('lets a press reach the pill’s Cancel, holds every other, and Esc cancels', async () => {
    render(
      <>
        <LongWriteGate />
        <ToastLayer />
      </>,
    )
    shown()
    const button = pill()?.querySelector('.toast-action')
    if (button == null) throw new Error('no Cancel on the pill')
    expect(button.textContent).toContain('Cancel')
    // A key or a press anywhere else is held back.
    expect(heldBack('keydown', document.body, { key: 'a' })).toBe(true)
    expect(heldBack('pointerdown', document.body)).toBe(true)
    // A press on the pill passes.
    expect(heldBack('pointerdown', button)).toBe(false)
    expect(service.cancelLongWrite).not.toHaveBeenCalled()
    // Esc is the Cancel: the line says so at once, and the window stays shut.
    await act(async () => {
      heldBack('keydown', document.body, { key: 'Escape' })
      await Promise.resolve()
    })
    expect(service.cancelLongWrite).toHaveBeenCalledWith(1)
    expect(pill()?.textContent).toContain('Putting everything back…')
    expect(pill()?.querySelector('.toast-action')?.classList.contains('is-gone')).toBe(true)
    expect(root().hasAttribute('inert')).toBe(true)
    // A second Esc asks nothing more.
    heldBack('keydown', document.body, { key: 'Escape' })
    expect(service.cancelLongWrite).toHaveBeenCalledTimes(1)
    // Rolled back: the window takes input again, and the line says nothing changed.
    hear(1_600, 30, { ended: true, cancellable: false, outcome: 'cancelled' })
    expect(root().hasAttribute('inert')).toBe(false)
    expect(pill()?.textContent).toBe('Cancelled. Nothing changed.')
    expect(heldBack('keydown', document.body, { key: 'a' })).toBe(false)
  })

  it('a press on Cancel cancels; a cancel the main process refuses puts the count back', async () => {
    service.cancelLongWrite.mockResolvedValue(false)
    render(
      <>
        <LongWriteGate />
        <ToastLayer />
      </>,
    )
    shown()
    await act(async () => {
      pill()?.querySelector<HTMLButtonElement>('.toast-action')?.click()
      await Promise.resolve()
    })
    expect(service.cancelLongWrite).toHaveBeenCalledWith(1)
    expect(pill()?.textContent).toContain('Removing the tag from 30 of 400 nodes…')
  })

  it('fades Cancel once the last slice ran, and Esc then asks nothing', () => {
    render(
      <>
        <LongWriteGate />
        <ToastLayer />
      </>,
    )
    shown()
    hear(1_500, 400, { cancellable: false })
    expect(pill()?.querySelector('.toast-action')?.classList.contains('is-gone')).toBe(true)
    heldBack('keydown', document.body, { key: 'Escape' })
    expect(service.cancelLongWrite).not.toHaveBeenCalled()
  })

  it('gives Esc to an overlay opened over the gate first, and the write is not cancelled by it', () => {
    render(
      <>
        <LongWriteGate />
        <ToastLayer />
      </>,
    )
    shown()
    const above = vi.fn()
    const leave = pushOverlay(above)
    heldBack('keydown', document.body, { key: 'Escape' })
    expect(above).toHaveBeenCalledTimes(1)
    expect(service.cancelLongWrite).not.toHaveBeenCalled()
    leave()
    heldBack('keydown', document.body, { key: 'Escape' })
    expect(service.cancelLongWrite).toHaveBeenCalledWith(1)
  })

  it('gives Esc to nothing beneath the gate', () => {
    render(
      <>
        <LongWriteGate />
        <ToastLayer />
      </>,
    )
    const beneath = vi.fn()
    const leave = pushOverlay(beneath)
    shown('outside')
    expect(heldBack('keydown', document.body, { key: 'Escape' })).toBe(true)
    expect(beneath).not.toHaveBeenCalled()
    leave()
  })

  it('carries no Cancel for a reload from outside: its files changed already', () => {
    render(
      <>
        <LongWriteGate />
        <ToastLayer />
      </>,
    )
    shown('outside')
    expect(pill()?.querySelector('.toast-action')).toBeNull()
    expect(heldBack('keydown', document.body, { key: 'Escape' })).toBe(true)
    expect(service.cancelLongWrite).not.toHaveBeenCalled()
  })
})

// EA15d part 5 (§4.3): another device's large change is a quiet line, and
// the window stays open.
describe('LongWriteGate, another device’s large change', () => {
  /** The main process's word on take 7, heard at `at` ms. */
  function take(at: number, done: number, total: number, extra: Partial<LongWriteProgress> = {}): void {
    now = at
    act(() => {
      service.heard?.({ id: 7, kind: 'device', done, total, ended: false, cancellable: false, blocking: false, from: 'Studio Mac', ...extra })
    })
  }
  const mount = () =>
    render(
      <>
        <LongWriteGate />
        <ToastLayer />
      </>,
    )
  const open = (): boolean => !root().hasAttribute('inert') && !document.documentElement.hasAttribute('data-long-write')

  it('draws nothing for a take that ends under 0.3 s', () => {
    mount()
    take(1_100, 0, 0)
    take(1_200, 0, 0, { ended: true, outcome: 'done' })
    expect(pill()).toBeNull()
  })

  it('shows the line from 0.3 s, counts in place, and leaves every key and press to the window', () => {
    mount()
    take(1_100, 0, 0)
    take(1_300, 0, 0)
    expect(pill()?.textContent).toBe('Reading changes from Studio Mac…')
    expect(pill()?.classList.contains('toast--status')).toBe(true)
    // Quiet: no Cancel, no bar, a plain pill; nothing shut.
    expect(pill()?.querySelector('.toast-action')).toBeNull()
    expect(pill()?.classList.contains('toast--asks')).toBe(false)
    expect(open()).toBe(true)
    expect(heldBack('keydown', document.body, { key: 'a' })).toBe(false)
    expect(heldBack('pointerdown', document.body)).toBe(false)
    expect(heldBack('keydown', document.body, { key: 'Escape' })).toBe(false)
    const before = pill()
    take(2_000, 1200, 4300)
    expect(pill()).toBe(before)
    expect(pill()?.textContent).toBe('Taking in 1,200 of 4,300 nodes from Studio Mac…')
    // Past 5 s in, still no bar.
    take(7_000, 2000, 4300)
    expect(pill()?.querySelector('[role="progressbar"]')).toBeNull()
    expect(open()).toBe(true)
  })

  it('says what it took in as the line leaves, held as a toast does, the window never shut', () => {
    mount()
    take(1_100, 0, 0)
    take(1_300, 0, 0)
    take(2_000, 4300, 4300, { ended: true, outcome: 'done' })
    expect(pill()?.textContent).toBe('Took in 4,300 nodes from Studio Mac')
    expect(currentToast()?.status).toBeUndefined()
    expect(open()).toBe(true)
  })

  it('holds a take that couldn’t finish as a failure', () => {
    mount()
    take(1_100, 0, 0)
    take(1_300, 0, 0)
    take(2_000, 100, 4300, { ended: true, outcome: 'failed' })
    expect(pill()?.textContent).toBe('Couldn’t finish taking in the changes from Studio Mac. Aleph tries again shortly.')
    expect(currentToast()?.failed).toBe(true)
  })

  it('lets a write of yours take the pill in place and shut the window, and gives the take’s line back when it ends', () => {
    mount()
    take(1_100, 0, 0)
    take(1_300, 900, 4300)
    const id = currentToast()?.id
    // Your write shows once it has run 0.3 s: the same pill, its text replaced.
    hear(2_000, 10)
    hear(2_300, 30)
    expect(pill()?.textContent).toContain('Removing the tag from 30 of 400 nodes…')
    expect(currentToast()?.id).toBe(id)
    expect(root().hasAttribute('inert')).toBe(true)
    // The write ends: the window opens in the same commit.
    hear(2_500, 400, { ended: true, cancellable: false, outcome: 'done' })
    expect(open()).toBe(true)
    // The take, still running, reports again and has the line back.
    take(2_700, 1100, 4300)
    expect(pill()?.textContent).toBe('Taking in 1,100 of 4,300 nodes from Studio Mac…')
    expect(open()).toBe(true)
  })
})
