import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { QUICK_CAPTURE_ACTION, QUICK_CAPTURE_KEYS } from '@aleph/shared'
import { ACTION_CATALOG } from './action-catalog.js'
import { readActions, useProvideActions } from './action-registry.js'
import { bindKeys, currentOverrides, effectiveKeys, eventMatches, globalHolder, keysOf, resetKeymap } from './keymap.js'
import { setFeature } from './features.js'
import { IS_MAC } from './keys.js'
import { changeWorkspaceSettings, workspaceSettings } from './workspace-settings.js'

const MOD = IS_MAC ? { metaKey: true } : { ctrlKey: true }
const press = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)

afterEach(() => {
  resetKeymap()
  bindKeys(QUICK_CAPTURE_ACTION, undefined)
})

describe('a press read against keys (K2)', () => {
  it('matches a letter by the layout or its place, with the modifiers exact', () => {
    expect(eventMatches('Mod+B', press({ key: 'b', code: 'KeyB', ...MOD }))).toBe(true)
    expect(eventMatches('Mod+B', press({ key: 'b', code: 'KeyB', ...MOD, shiftKey: true }))).toBe(false)
    expect(eventMatches('Mod+B', press({ key: 'b', code: 'KeyB' }))).toBe(false)
  })

  it('matches a digit by its place, whatever Shift types', () => {
    expect(eventMatches('Mod+Shift+1', press({ key: '!', code: 'Digit1', shiftKey: true, ...MOD }))).toBe(true)
    expect(eventMatches('Mod+Shift+1', press({ key: '"', code: 'Digit1', shiftKey: true, ...MOD }))).toBe(true)
  })

  it('matches a symbol by the character, Option or not: a Portuguese layout types [ with Option', () => {
    expect(eventMatches('Mod+[', press({ key: '[', code: 'BracketLeft', ...MOD }))).toBe(true)
    expect(eventMatches('Mod+[', press({ key: '[', code: 'Digit8', altKey: true, ...MOD }))).toBe(true)
    expect(eventMatches('Mod+[', press({ key: '“', code: 'BracketLeft', altKey: true, ...MOD }))).toBe(false)
  })

  it('matches Space by its place: Option+Space types a no-break space on the Mac', () => {
    expect(eventMatches('Alt+Mod+Space', press({ key: '\u00a0', code: 'Space', altKey: true, ...MOD }))).toBe(true)
    expect(eventMatches('Mod+Space', press({ key: ' ', code: 'Space', ...MOD }))).toBe(true)
    expect(eventMatches('Mod+Space', press({ key: ' ', code: 'Space', altKey: true, ...MOD }))).toBe(false)
  })
})

describe('recording keys (K2)', () => {
  it('names a chord, and refuses typing', () => {
    expect(keysOf(press({ key: 'k', code: 'KeyK', ...MOD }))).toBe('Mod+K')
    expect(keysOf(press({ key: 'K', code: 'KeyK', shiftKey: true, ...MOD }))).toBe('Shift+Mod+K')
    expect(keysOf(press({ key: '∫', code: 'KeyB', altKey: true, ...MOD }))).toBe('Alt+Mod+B')
    expect(keysOf(press({ key: '[', code: 'Digit8', altKey: true, ...MOD }))).toBe('Mod+[')
    expect(keysOf(press({ key: 'Tab', code: 'Tab' }))).toBe('Tab')
    expect(keysOf(press({ key: '\u00a0', code: 'Space', altKey: true, ...MOD }))).toBe('Alt+Mod+Space')
    expect(keysOf(press({ key: 'b', code: 'KeyB' }))).toBeNull()
    expect(keysOf(press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull()
  })

  it('takes keys another action had, and puts defaults back', () => {
    expect(effectiveKeys('text.bold')).toBe('Mod+B')
    expect(bindKeys('text.italic', 'Mod+B')).toBe('text.bold')
    expect(effectiveKeys('text.italic')).toBe('Mod+B')
    expect(effectiveKeys('text.bold')).toBeUndefined()
    bindKeys('text.bold', undefined)
    expect(effectiveKeys('text.bold')).toBe('Mod+B')
    resetKeymap()
    expect(effectiveKeys('text.italic')).toBe('Mod+I')
  })
})

describe('one action to a key (backlog #1735)', () => {
  /** What the palette lists, with every action of the catalog on offer. */
  const listed = () => {
    const { unmount } = renderHook(() => {
      useProvideActions('test', () => ACTION_CATALOG.map((a) => ({ ...a, run: () => {} })))
    })
    const keys = new Map(readActions().map((a) => [a.id, a.keys]))
    unmount()
    return keys
  }

  it('lists no key by an action whose default the person gave another', () => {
    // As a workspace holds it whose Add tag had Cmd+T before New tab did.
    void changeWorkspaceSettings({ shortcuts: { 'row.add-tag': 'Mod+T' } })
    expect(listed().get('row.add-tag')).toBe('Mod+T')
    expect(listed().get('app.new-tab')).toBeUndefined()
    // The rebinding gone, New tab has its default again, and nothing was stored for it.
    expect(workspaceSettings().shortcuts).toEqual({ 'row.add-tag': 'Mod+T' })
    bindKeys('row.add-tag', undefined)
    expect(listed().get('app.new-tab')).toBe('Mod+T')
  })

  it('leaves the keys to the first of two actions the settings give them to', () => {
    void changeWorkspaceSettings({ shortcuts: { 'row.add-tag': 'Mod+J', 'row.duplicate': 'Mod+J' } })
    expect(effectiveKeys('row.add-tag')).toBe('Mod+J')
    expect(effectiveKeys('row.duplicate')).toBeUndefined()
  })

  it('takes a default given back from the action that has it since', () => {
    bindKeys('text.italic', 'Mod+B')
    expect(bindKeys('text.bold', undefined)).toBe('text.italic')
    expect(effectiveKeys('text.bold')).toBe('Mod+B')
    expect(effectiveKeys('text.italic')).toBeUndefined()
  })

  it('takes nothing for an action this version has no name for', () => {
    void changeWorkspaceSettings({ shortcuts: { 'row.from-later': 'Mod+B' } })
    expect(effectiveKeys('text.bold')).toBe('Mod+B')
  })

  it('lists no key a global action holds but by that action', () => {
    bindKeys(QUICK_CAPTURE_ACTION, 'Mod+B')
    expect(listed().get('text.bold')).toBeUndefined()
    expect(listed().get(QUICK_CAPTURE_ACTION)).toBe('Mod+B')
  })

  it('reads a section’s key by its place among those shown', async () => {
    await setFeature('map', false)
    try {
      expect(effectiveKeys('go.library')).toBe('Mod+4')
      expect(bindKeys('row.duplicate', 'Mod+4')).toBe('go.library')
      expect(effectiveKeys('go.tags')).toBe('Mod+5')
    } finally {
      await setFeature('map', true)
    }
  })
})

describe('the keymap split (V2)', () => {
  it('keeps a global action’s keys this Mac’s, and every other action’s the workspace’s', () => {
    bindKeys(QUICK_CAPTURE_ACTION, 'Ctrl+Alt+J')
    bindKeys('row.add-tag', 'Mod+Shift+K')
    expect(workspaceSettings().shortcuts).toEqual({ 'row.add-tag': 'Mod+Shift+K' })
    expect(currentOverrides()).toEqual({ 'row.add-tag': 'Mod+Shift+K', [QUICK_CAPTURE_ACTION]: 'Ctrl+Alt+J' })
    expect(effectiveKeys(QUICK_CAPTURE_ACTION)).toBe('Ctrl+Alt+J')
  })

  it('refuses a workspace’s action the keys a global action holds, which keeps them', () => {
    expect(globalHolder(QUICK_CAPTURE_KEYS)).toBe(QUICK_CAPTURE_ACTION)
    expect(bindKeys('row.note', QUICK_CAPTURE_KEYS)).toBeNull()
    expect(effectiveKeys('row.note')).toBe('Alt+Enter')
    expect(effectiveKeys(QUICK_CAPTURE_ACTION)).toBe(QUICK_CAPTURE_KEYS)
    expect(workspaceSettings().shortcuts).toEqual({})
    // Given others, quick capture lets its default go.
    bindKeys(QUICK_CAPTURE_ACTION, 'Ctrl+Alt+J')
    expect(globalHolder(QUICK_CAPTURE_KEYS)).toBeNull()
    bindKeys('row.note', QUICK_CAPTURE_KEYS)
    expect(effectiveKeys('row.note')).toBe(QUICK_CAPTURE_KEYS)
  })

  it('takes no keys from a workspace’s action for a global one: the global key holds them on this Mac', () => {
    expect(bindKeys(QUICK_CAPTURE_ACTION, 'Mod+B')).toBeNull()
    expect(effectiveKeys('text.bold')).toBe('Mod+B')
    expect(globalHolder('Mod+B')).toBe(QUICK_CAPTURE_ACTION)
    expect(workspaceSettings().shortcuts).toEqual({})
  })

  it('resets every action but the global ones', () => {
    bindKeys(QUICK_CAPTURE_ACTION, 'Ctrl+Alt+J')
    bindKeys('text.bold', 'Mod+Shift+B')
    resetKeymap()
    expect(effectiveKeys('text.bold')).toBe('Mod+B')
    expect(effectiveKeys(QUICK_CAPTURE_ACTION)).toBe('Ctrl+Alt+J')
  })
})
