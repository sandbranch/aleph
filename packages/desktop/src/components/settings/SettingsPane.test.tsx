// The Settings pane (docs/plans/appearance-settings.md, revised
// 2026-10-01 and 2026-10-24): a window. A click outside does nothing; the
// colours apply at once and stay, a strip keeping its change when its
// press, drag or key step ends, and Revert takes them back to what they
// were when the pane opened. The theme stays immediate, as it was in the
// profile menu. The strips' pixels are canvas and live in the e2e spec;
// here the keyboard drives them, which exercises the same path.
//
// The colours, the text and spellcheck are the workspace's settings
// (docs/plans/v2-self-contained-workspace.md), which the main process keeps:
// here a bridge stands in for it, holding them and taking each write.

import { afterEach, beforeAll, describe, expect, it, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { DEFAULT_APPEARANCE, DEFAULT_WORKSPACE_SETTINGS, readAppearanceSettings, type IdentityView, type WorkspaceSettings } from '@aleph/shared'
import { followWorkspaceSettings, loadWorkspaceSettings } from '../../lib/workspace-settings.js'
import { SettingsPane } from './SettingsPane.js'

/** The workspace's settings as the main process keeps them, and each write the window sent. */
let kept: WorkspaceSettings
let writes: Array<Partial<WorkspaceSettings>>
/** The main process's word of a change made in another window. */
let tell: ((settings: WorkspaceSettings) => void) | null = null

function workspace(seed: Partial<WorkspaceSettings> = {}): void {
  kept = { ...DEFAULT_WORKSPACE_SETTINGS, ...seed }
  writes = []
  vi.stubGlobal('aleph', {
    workspaceSettingsSync: () => kept,
    setWorkspaceSettings: async (patch: Partial<WorkspaceSettings>) => {
      writes.push(patch)
      kept = { ...kept, ...patch }
      return kept
    },
    onWorkspaceSettingsChanged: (callback: (settings: WorkspaceSettings) => void) => {
      tell = callback
      return () => {}
    },
  })
  // The window's boot read.
  loadWorkspaceSettings()
}

// The window follows the settings once, as it does at its start, so every case runs with the other window's word
// heard, alone or in the file. The word reaches the module's own handler, whichever bridge a case stands up later
// (RA9, docs/test-audit.md: followed by the case that needed it while `tell` was empty, so run alone it took a path
// the whole file never took).
beforeAll(() => {
  workspace()
  followWorkspaceSettings()
})

// Each case's stubs, the bridge and matchMedia, taken back after it.
afterEach(() => {
  vi.unstubAllGlobals()
})

// jsdom has no matchMedia; the pane asks it which palette is drawing.
beforeEach(() => {
  workspace()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  for (const prop of ['--chrome-h', '--chrome-s', '--chrome-depth', '--accent-h', '--accent-c', '--accent-l', '--accent-l-dark']) {
    document.documentElement.style.removeProperty(prop)
  }
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  )
})

const tintPad = (): HTMLElement => screen.getByRole('slider', { name: 'Chrome hue' })
const rootHue = (): string => document.documentElement.style.getPropertyValue('--chrome-h')
const rootProp = (name: string): string => document.documentElement.style.getPropertyValue(name)
// A strip steps by a hundredth, Shift by a twentieth, rounded to a thousandth.
const stepHue = (hue: number, step: number) => (Math.round((hue / 360 + step) * 1000) / 1000) * 360
/** The colours the window wrote, the last of them; undefined for none. */
const savedColours = () => writes.flatMap((w) => (w.appearance === undefined ? [] : [w.appearance])).at(-1)

/**
 * The pane on Appearance, where these tests' controls are: it opens on the
 * rail's first entry (backlog #1614), so each opens Appearance first.
 */
function renderPane(onClose: () => void = () => {}) {
  // `at` names the section; its row is none, so no control takes the focus.
  return render(<SettingsPane onClose={onClose} at={{ section: 'appearance', row: 'none', seq: 1 }} />)
}

describe('SettingsPane', () => {
  it('offers the three theme preferences and applies a choice at once', () => {
    renderPane()
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(localStorage.getItem('aleph.theme')).toBe('dark')
    // Three states, not a switch: "Auto" stays reachable.
    fireEvent.click(screen.getByRole('radio', { name: 'Auto' }))
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
    expect(localStorage.getItem('aleph.theme')).toBe('system')
  })

  it('applies a strip step at once and keeps it', () => {
    renderPane()
    fireEvent.keyDown(tintPad(), { key: 'ArrowRight' })
    const hue = stepHue(DEFAULT_APPEARANCE.chromeHue, 0.01)
    expect(Number(rootHue())).toBeCloseTo(hue, 6)
    expect(savedColours()?.chromeHue).toBeCloseTo(hue, 6)
    expect(kept.appearance.chromeHue).toBeCloseTo(hue, 6)
  })

  it('leaves a kept change on the chrome when the pane goes, however it goes', () => {
    const { unmount } = renderPane()
    fireEvent.keyDown(tintPad(), { key: 'ArrowRight' })
    const hue = stepHue(DEFAULT_APPEARANCE.chromeHue, 0.01)
    // Cmd+, toggling the pane away unmounts it without the close button.
    unmount()
    expect(Number(rootHue())).toBeCloseTo(hue, 6)
    expect(kept.appearance.chromeHue).toBeCloseTo(hue, 6)
  })

  it('Revert takes the colours back to what they were when the pane opened, and keeps that', () => {
    workspace({ appearance: { ...DEFAULT_APPEARANCE, chromeHue: 140 } })
    renderPane()
    fireEvent.keyDown(tintPad(), { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(tintPad(), { key: 'ArrowRight' })
    expect(kept.appearance.chromeHue).toBeCloseTo(stepHue(stepHue(140, 0.05), 0.01), 6)
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }))
    expect(rootHue()).toBe('140')
    expect(savedColours()?.chromeHue).toBe(140)
    expect(kept.appearance.chromeHue).toBe(140)
    expect(screen.getByRole('button', { name: 'Revert' })).toBeDisabled()
  })

  it('draws a change made in another window at once, and a step here lands on it', async () => {
    renderPane()
    act(() => tell?.({ ...kept, appearance: { ...DEFAULT_APPEARANCE, chromeHue: 140 } }))
    expect(rootHue()).toBe('140')
    fireEvent.keyDown(tintPad(), { key: 'ArrowRight' })
    expect(Number(rootHue())).toBeCloseTo(stepHue(140, 0.01), 6)
    expect(kept.appearance.chromeHue).toBeCloseTo(stepHue(140, 0.01), 6)
    // The step's write answered (lib/workspace-settings.ts: word that comes
    // while one is out is older than the window), the other window's next.
    await act(async () => {})
    act(() => tell?.({ ...kept, appearance: { ...DEFAULT_APPEARANCE, chromeHue: 200 } }))
    expect(rootHue()).toBe('200')
    expect(tintPad()).toHaveAttribute('aria-valuetext', '200°')
  })

  it('keeps a text step and the spellcheck switch in the workspace’s settings at once', () => {
    renderPane()
    fireEvent.click(screen.getByRole('radio', { name: 'Large' }))
    expect(document.documentElement.getAttribute('data-text-size')).toBe('large')
    expect(writes).toContainEqual({ text: { size: 'large', width: 'standard' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Spellcheck' }))
    expect(screen.getByRole('switch', { name: 'Spellcheck' })).toHaveAttribute('aria-checked', 'true')
    expect(writes).toContainEqual({ spellcheck: true })
  })

  it('a click outside does nothing; Esc and the close button dismiss', () => {
    const onClose = vi.fn()
    renderPane(onClose)
    fireEvent.mouseDown(document.body)
    fireEvent.click(document.body)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('has no Save; Revert waits for a change, Use defaults for colours off the defaults', () => {
    renderPane()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Revert' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Use defaults' })).toBeDisabled()
    fireEvent.keyDown(tintPad(), { key: 'ArrowUp' })
    expect(screen.getByRole('button', { name: 'Revert' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Use defaults' })).toBeEnabled()
  })

  it('Use defaults puts back the designed palette and keeps it', () => {
    workspace({ appearance: { ...DEFAULT_APPEARANCE, chromeHue: 140 } })
    renderPane()
    fireEvent.click(screen.getByRole('button', { name: 'Use defaults' }))
    expect(rootHue()).toBe('')
    expect(savedColours()?.chromeHue).toBe(DEFAULT_APPEARANCE.chromeHue)
    expect(kept.appearance.chromeHue).toBe(DEFAULT_APPEARANCE.chromeHue)
  })

  it('the accent axis bottoms out on the safe floor, never grey', () => {
    renderPane()
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Accent vividness' }), { key: 'Home' })
    // Vividness 0 is a position ON the strip: the derived chroma stays at
    // the per-hue floor, so the knob the root carries is a colour.
    expect(Number(rootProp('--accent-c'))).toBeGreaterThanOrEqual(0.05)
  })

  it('the depth strip steps the chrome down, the designed palette at its start', () => {
    renderPane()
    const depth = screen.getByRole('slider', { name: 'Chrome depth' })
    expect(depth).toHaveAttribute('aria-valuenow', '0')
    fireEvent.keyDown(depth, { key: 'End' })
    expect(rootProp('--chrome-depth')).toBe('1.0000')
    expect(depth).toHaveAttribute('aria-valuetext', '100%')
  })

  it('loads a record saved before the depth, its colours as they were', () => {
    // The main process reads the file's record so.
    workspace({ appearance: readAppearanceSettings({ chromeHue: 263.77, chromeSat: 0.1266, accentHue: 13.59, accentSat: 1 }) })
    renderPane()
    expect(screen.getByRole('slider', { name: 'Accent hue' })).toHaveAttribute('aria-valuetext', '14°')
    expect(screen.getByRole('slider', { name: 'Chrome depth' })).toHaveAttribute('aria-valuenow', '0')
    expect(screen.getByRole('button', { name: 'Revert' })).toBeDisabled()
  })

  it('shows Identity in the rail only while identity is on (docs/plans/n1-identity.md, 4.6)', async () => {
    const { identityCalls } = await import('../../hooks/useIdentity.js')
    const answer = (view: IdentityView) => {
      vi.stubGlobal('aleph', { ...window.aleph, identityState: () => Promise.resolve(view) })
      return act(async () => {
        await identityCalls.refresh()
      })
    }
    renderPane()
    expect(screen.queryByRole('button', { name: 'Identity' })).toBeNull()
    await answer({ available: true, status: 'unavailable', keyStore: 'system' })
    fireEvent.click(screen.getByRole('button', { name: 'Identity' }))
    expect(screen.getByRole('heading', { name: 'Identity' })).toBeTruthy()
    expect(screen.getByText('The system’s key store isn’t answering.')).toBeTruthy()
    await answer({ available: false })
    expect(screen.queryByRole('button', { name: 'Identity' })).toBeNull()
  })
})
