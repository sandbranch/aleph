// Cmd+K offers every theme but the one Aleph is on, after you set it in
// Settings too (your Inbox of 2026-11-18): each holder of the preference in
// a window takes a change one of them makes.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

const heard = vi.hoisted(() => ({ callback: null as ((preference: string) => void) | null }))
vi.mock('../lib/ipc.js', () => ({
  beginTheme: vi.fn(async () => ({ scheme: 'light', material: false })),
  onThemeChanged: vi.fn((callback: (preference: string) => void) => {
    heard.callback = callback
    return () => {}
  }),
  setNativeTheme: vi.fn(async () => {}),
}))

const { applyStoredThemeEarly, followThemeAcrossWindows, useTheme } = await import('./useTheme.js')
const ipc = await import('../lib/ipc.js')

describe('the theme in one window', () => {
  it('reaches every holder when one of them sets it', () => {
    const settings = renderHook(() => useTheme())
    const palette = renderHook(() => useTheme())
    act(() => {
      settings.result.current.setPreference('dark')
    })
    expect(palette.result.current.preference).toBe('dark')
    act(() => {
      palette.result.current.setPreference('light')
    })
    expect(settings.result.current.preference).toBe('light')
  })
})

describe('the theme across windows and at launch', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-theme')
    localStorage.removeItem('aleph.theme')
    vi.clearAllMocks()
  })

  it('takes a theme another window set: stored, drawn on the page and held by every holder in this window', () => {
    followThemeAcrossWindows()
    const holder = renderHook(() => useTheme())
    act(() => heard.callback?.('dark'))
    expect(localStorage.getItem('aleph.theme')).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(holder.result.current.preference).toBe('dark')
    expect(ipc.setNativeTheme).toHaveBeenCalledWith('dark')
  })

  it('ignores a value that is no theme', () => {
    followThemeAcrossWindows()
    act(() => heard.callback?.('sepia'))
    expect(localStorage.getItem('aleph.theme')).toBeNull()
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('sets the stored theme on the page before anything mounts, and leaves the attribute off for the system theme', () => {
    localStorage.setItem('aleph.theme', 'dark')
    applyStoredThemeEarly()
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(ipc.setNativeTheme).toHaveBeenCalledWith('dark')
    localStorage.setItem('aleph.theme', 'system')
    applyStoredThemeEarly()
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('turns transitions off for a switch with no fade, as the attribute changes and not after (D116)', () => {
    const root = document.documentElement
    const seen: boolean[] = []
    const set = root.setAttribute.bind(root)
    const spy = vi.spyOn(root, 'setAttribute').mockImplementation((name, value) => {
      seen.push(root.classList.contains('theme-at-once'))
      set(name, value)
    })
    try {
      followThemeAcrossWindows()
      act(() => heard.callback?.('dark'))
      expect(seen).toEqual([true])
      expect(root.classList.contains('theme-at-once')).toBe(false)
      expect(root.getAttribute('data-theme')).toBe('dark')
      localStorage.setItem('aleph.theme', 'light')
      applyStoredThemeEarly()
      expect(seen).toEqual([true, true])
      expect(root.classList.contains('theme-at-once')).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})
