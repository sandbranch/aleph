// Custom shortcuts (K2, docs/plans/custom-shortcuts.md): the keys the person
// gave each action, over the catalog's defaults, and how a key press is
// read against them. A global action's keys (quick capture's, which work in
// every app) are this Mac's, in app data; every other action's are the
// workspace's, in its settings (docs/plans/v2-self-contained-workspace.md).
// A workspace's action can't take keys a global action holds, and Reset all
// leaves those alone: a binding in one workspace changes no other.
//
// Keys are written `Mod+Shift+K`: `Mod` is Cmd on the Mac and Ctrl
// elsewhere, where a `Ctrl+` binding reads the same key (`Ctrl+Tab` matches
// Control+Tab) and wins over a `Mod+` one for the same press. A letter matches its key on the layout, or its place; a digit
// its place, since Shift changes what a digit types; a symbol (`[`, `.`)
// the character the layout produces, with or without Option, which is how
// a Portuguese layout types `[` (Option+8): Cmd+[ is Cmd+Option+8 there.

import { useSyncExternalStore } from 'react'
import { isGlobalAction, splitKeymap, type Features, type Keymap, present } from '@aleph/shared'
import { getKeymap, onKeymapChanged, setKeymap } from './ipc.js'
import { IS_MAC, isModKey } from './keys.js'
import { ACTION_CATALOG, catalogAction } from './action-catalog.js'
import { features } from './features.js'
import { goSection, sectionKeys } from './sections.js'
import { changeWorkspaceSettings, subscribeWorkspaceSettings, workspaceSettings } from './workspace-settings.js'

/** This Mac's keys for the global actions. */
let macKeys: Keymap = {}
const listeners = new Set<() => void>()

function setMacKeys(next: Keymap): void {
  macKeys = splitKeymap(next).global
  for (const l of listeners) l()
}

let listening = false

/**
 * Read this Mac's keys for the global actions from app data, once at start,
 * and take the keys set in another window as they change (2026-10-11: quick
 * capture kept the keys it opened with). The workspace's come with its
 * settings.
 */
export async function loadKeymap(): Promise<void> {
  if (!listening) {
    listening = true
    onKeymapChanged(setMacKeys)
  }
  setMacKeys(await getKeymap())
}

let merged: { shortcuts: Keymap; mac: Keymap; features: Features; keymap: Keymap } | null = null

/**
 * The keys that differ from the defaults: the workspace's, and this Mac's for
 * the global actions, with no key held by two of the workspace's actions
 * (`oneHolderEach`).
 */
export function currentOverrides(): Keymap {
  const shortcuts = workspaceSettings().shortcuts
  const on = features()
  if (merged?.shortcuts !== shortcuts || merged.mac !== macKeys || merged.features !== on) {
    merged = { shortcuts, mac: macKeys, features: on, keymap: { ...oneHolderEach(shortcuts), ...macKeys } }
  }
  return merged.keymap
}

/**
 * The workspace's keys, each held by one action: keys the person gave an
 * action are its own, and an action whose default they are has none. A
 * default can come to a key after the person gave it away: New tab's Cmd+T
 * arrived in a workspace where Add tag had it, and the palette listed both
 * (backlog #1735). Of two actions given the same keys, which only a hand edit
 * or two computers' changes can leave, the first holds them. Off the Mac,
 * keys naming Ctrl hold a press before keys naming Mod, as `eventMatches`
 * reads it.
 */
function oneHolderEach(shortcuts: Keymap): Keymap {
  // An action this version doesn't know takes nothing from one it does.
  const given = Object.keys(shortcuts).filter((id) => catalogAction(id) !== undefined)
  const rest = ACTION_CATALOG.map((a) => a.id).filter((id) => !Object.hasOwn(shortcuts, id) && !isGlobalAction(id))
  const wants = [...given.map((id) => ({ id, keys: shortcuts[id] })), ...rest.map((id) => ({ id, keys: defaultKeys(id) }))]
    .flatMap(({ id, keys }) => (keys === null || keys === undefined ? [] : [{ id, keys }]))
  const namesCtrl = (keys: string) => !IS_MAC && parse(keys).ctrl
  const out: Keymap = { ...shortcuts }
  const held: string[] = []
  for (const { id, keys } of [...wants.filter((w) => namesCtrl(w.keys)), ...wants.filter((w) => !namesCtrl(w.keys))]) {
    if (held.some((h) => sameKeys(h, keys))) out[id] = null
    else held.push(keys)
  }
  return out
}

/** The keys `id` has while the person gives it no others: the catalog's, and a section's by its place among those this computer shows. */
export function defaultKeys(id: string): string | undefined {
  const section = goSection(id)
  return section === null ? catalogAction(id)?.keys : sectionKeys(section, features())
}

/**
 * Give `id` new keys (`null` for none), or its default back (`undefined`).
 * Keys another action of its own kind has are taken from it, a default given
 * back as much as new ones: it has none until reset. A workspace's action is
 * refused keys a global action holds, and a global action takes none from a
 * workspace's. Returns the action that lost them.
 */
export function bindKeys(id: string, keys: string | null | undefined): string | null {
  const global = isGlobalAction(id)
  if (!global && keys !== undefined && keys !== null && globalHolder(keys) !== null) return null
  const next: Keymap = { ...(global ? macKeys : workspaceSettings().shortcuts) }
  let took: string | null = null
  const wanted = keys === undefined ? defaultKeys(id) : keys
  if (wanted !== undefined && wanted !== null) {
    for (const other of allIdsWithKeys(wanted)) {
      if (other === id || isGlobalAction(other) !== global) continue
      next[other] = null
      took = other
    }
  }
  if (keys === undefined || keys === defaultKeys(id)) delete next[id]
  else next[id] = keys
  if (global) {
    setMacKeys(next)
    void setKeymap(next).catch((err: unknown) => { console.error('keymap not saved', err) })
  } else {
    void changeWorkspaceSettings({ shortcuts: next })
  }
  return took
}

/** Every action back to its default keys, but the global actions': theirs are this Mac's. */
export function resetKeymap(): void {
  void changeWorkspaceSettings({ shortcuts: {} })
}

/** The keys `id` answers to now: the person's, else `fallback` or its default. */
export function effectiveKeys(id: string, fallback?: string): string | undefined {
  const overrides = currentOverrides()
  if (Object.hasOwn(overrides, id)) return overrides[id] ?? undefined
  return fallback ?? defaultKeys(id)
}

/** The global action holding `keys` on this Mac, which takes them before any window; null for none. */
export function globalHolder(keys: string): string | null {
  return allIdsWithKeys(keys).find(isGlobalAction) ?? null
}

function allIdsWithKeys(keys: string): string[] {
  const overrides = currentOverrides()
  const ids = new Set<string>()
  for (const [id, k] of Object.entries(overrides)) if (k !== null && sameKeys(k, keys)) ids.add(id)
  // A default the person hasn't changed counts too.
  return [...ids, ...defaultsWith(keys).filter((id) => !Object.hasOwn(overrides, id))]
}

function defaultsWith(keys: string): string[] {
  return ACTION_CATALOG.map((a) => a.id).filter((id) => {
    const own = defaultKeys(id)
    return own !== undefined && sameKeys(own, keys)
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const stop = subscribeWorkspaceSettings(listener)
  return () => {
    listeners.delete(listener)
    stop()
  }
}

/** The keys the person changed, as `currentOverrides`; re-renders on a change, in any window. */
export function useKeymap(): Keymap {
  return useSyncExternalStore(subscribe, currentOverrides)
}

// --- reading a key press --------------------------------------------------------

interface Parsed {
  mod: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  key: string
}

function parse(keys: string): Parsed {
  const parts = keys.split('+')
  // `Mod++`: the key itself is a plus.
  const key = keys.endsWith('++') ? '+' : present(parts.pop())
  return { mod: parts.includes('Mod'), ctrl: parts.includes('Ctrl'), alt: parts.includes('Alt'), shift: parts.includes('Shift'), key }
}

/** Off the Mac, Mod is Ctrl: the one Control key, whichever of the two names it. */
const control = (k: Parsed) => k.mod || k.ctrl

const sameKeys = (a: string, b: string) => {
  const x = parse(a)
  const y = parse(b)
  const sameControl = IS_MAC ? x.mod === y.mod && x.ctrl === y.ctrl : control(x) === control(y)
  return sameControl && x.alt === y.alt && x.shift === y.shift && x.key.toLowerCase() === y.key.toLowerCase()
}

const NAMED = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space'])
const isLetter = (k: string) => /^[a-z]$/i.test(k)
const isDigit = (k: string) => /^\d$/.test(k)
const isNamed = (k: string) => NAMED.has(k) || /^F\d{1,2}$/.test(k)

let ctrlBound: { overrides: Keymap; bindings: Parsed[] } | null = null

/** The keys in force that name Ctrl, as the person's changes leave them: theirs, else each action's default. */
function ctrlBindings(): Parsed[] {
  const overrides = currentOverrides()
  if (ctrlBound?.overrides !== overrides) {
    const bindings: Parsed[] = []
    for (const k of effectiveAll(overrides)) if (k.ctrl) bindings.push(k)
    ctrlBound = { overrides, bindings }
  }
  return ctrlBound.bindings
}

/** A global action's keys are the system's, which takes them before any window: they shadow nothing in one. */
function effectiveAll(overrides: Keymap): Parsed[] {
  const all: Parsed[] = []
  for (const [id, keys] of Object.entries(overrides)) if (keys !== null && !isGlobalAction(id)) all.push(parse(keys))
  for (const a of ACTION_CATALOG) if (a.keys !== undefined && !Object.hasOwn(overrides, a.id) && !isGlobalAction(a.id)) all.push(parse(a.keys))
  return all
}

/**
 * Whether the press `e` is `keys`. Off the Mac, Ctrl is the command key, so
 * `Ctrl+Tab` and `Mod+Tab` are one press there; when a binding that names
 * Ctrl and one that names Mod both read a press, the one naming Ctrl is the
 * more specific and takes it. On the Mac they are two keys, Control and
 * Command, and neither yields.
 */
export function eventMatches(keys: string, e: KeyboardEvent): boolean {
  const k = parse(keys)
  if (!matchesPress(k, e)) return false
  return IS_MAC || !k.mod || k.ctrl || !ctrlBindings().some((c) => matchesPress(c, e))
}

/**
 * The tab step a press makes by the keys `app.next-tab` and
 * `app.previous-tab` answer to now: 1 for the next tab, -1 for the one
 * before, 0 for neither. A rebinding, or an action left unbound, holds here.
 */
export function tabStep(e: KeyboardEvent): 1 | -1 | 0 {
  const next = effectiveKeys('app.next-tab')
  const previous = effectiveKeys('app.previous-tab')
  if (next && eventMatches(next, e)) return 1
  if (previous && eventMatches(previous, e)) return -1
  return 0
}

/** Whether a press is the keys `app.reopen-tab` answers to now (backlog #141). */
export function reopensTab(e: KeyboardEvent): boolean {
  const keys = effectiveKeys('app.reopen-tab')
  return keys !== undefined && eventMatches(keys, e)
}

/**
 * The step through history a press makes by the keys `go.back` and
 * `go.forward` answer to now: -1 for Back, 1 for Forward, 0 for neither. A
 * rebinding, or an action left unbound, holds here.
 */
export function historyStep(e: KeyboardEvent): 1 | -1 | 0 {
  const back = effectiveKeys('go.back')
  const forward = effectiveKeys('go.forward')
  if (back && eventMatches(back, e)) return -1
  if (forward && eventMatches(forward, e)) return 1
  return 0
}

function sameShiftAlt(k: Parsed, e: KeyboardEvent): boolean {
  return e.shiftKey === k.shift && e.altKey === k.alt
}

function modifiersMatch(k: Parsed, e: KeyboardEvent): boolean {
  return IS_MAC ? isModKey(e) === k.mod && e.ctrlKey === k.ctrl : e.ctrlKey === control(k)
}

function matchesPress(k: Parsed, e: KeyboardEvent): boolean {
  if (!modifiersMatch(k, e)) return false
  if (isLetter(k.key)) {
    const L = k.key.toUpperCase()
    if (e.code !== `Key${L}` && e.key.toUpperCase() !== L) return false
    return sameShiftAlt(k, e)
  }
  if (isDigit(k.key)) return e.code === `Digit${k.key}` && sameShiftAlt(k, e)
  // Space by its place: Option+Space types a no-break space on the Mac.
  if (k.key === 'Space') return e.code === 'Space' && sameShiftAlt(k, e)
  if (isNamed(k.key)) return e.key === k.key && sameShiftAlt(k, e)
  // A symbol: the character the layout gave, Option or not when the keys
  // name none, since a layout may need it to type the symbol at all.
  if (e.key !== k.key) return false
  return k.alt ? e.altKey : true
}

/** The key a press names, and whether it is a symbol the layout (or Option) made. */
function pressedKey(e: KeyboardEvent): { key: string; symbol: boolean } {
  if (/^Key[A-Z]$/.test(e.code) && (e.altKey || !isLetter(e.key))) return { key: e.code.slice(3), symbol: false }
  // Option+Space types a no-break space on the Mac: the key is still Space.
  if (e.code === 'Space') return { key: 'Space', symbol: false }
  // A symbol Option made, as a Portuguese layout makes `[` from Option+8.
  if (e.altKey && e.key.length === 1 && !/^[a-z0-9]$/i.test(e.key)) return { key: e.key, symbol: true }
  if (/^Digit\d$/.test(e.code)) return { key: e.code.slice(5), symbol: false }
  if (e.key === ' ') return { key: 'Space', symbol: false }
  if (e.key.length === 1) return { key: isLetter(e.key) ? e.key.toUpperCase() : e.key, symbol: !isLetter(e.key) }
  return { key: e.key, symbol: false }
}

/**
 * The keys a press makes, to record them, or null for a press that can't be
 * a shortcut: a modifier alone, or a character with no Cmd, Ctrl or Option,
 * which is typing.
 */
export function keysOf(e: KeyboardEvent): string | null {
  if (['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn'].includes(e.key)) return null
  const mod = isModKey(e)
  const ctrl = IS_MAC && e.ctrlKey
  const { key, symbol } = pressedKey(e)
  if (!isNamed(key) && !mod && !ctrl && !e.altKey) return null
  const parts: string[] = []
  if (ctrl) parts.push('Ctrl')
  // A symbol keeps the character Option made, and drops Option.
  if (e.altKey && !symbol) parts.push('Alt')
  if (e.shiftKey && !symbol) parts.push('Shift')
  if (mod) parts.push('Mod')
  return [...parts, key].join('+')
}

/** While Settings › Shortcuts records keys, no shortcut runs. */
let recording = false
export function setRecordingKeys(on: boolean): void {
  recording = on
}
export function isRecordingKeys(): boolean {
  return recording
}
