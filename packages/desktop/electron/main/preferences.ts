// This Mac's preferences the main process acts on, in `app-preferences.json`
// in app data. The renderer keeps its own (the theme, in localStorage), and
// the rest of Settings is the workspace's, in its folder
// (`workspace-settings.ts`); these are the ones the main process needs
// before, or without, the window, and that stay with the Mac
// (docs/plans/v2-self-contained-workspace.md).
//
// Record activity, since the main process records half the activity log
// itself; and the global actions' keys (K2, docs/plans/custom-shortcuts.md),
// quick capture's (W2), which work in every app. A key that moved to the
// workspace's settings is no longer read, so the next write drops it.
//
// One store per app, shared: each keeps the file in memory, so a second one
// would write back what it read before the other's change.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FEATURES_DEFAULT, MAP_SETTINGS_DEFAULT, UPDATE_SETTINGS_DEFAULT, readFeatures, readKeymap, readUpdateSettings, splitKeymap, type Features, type Keymap, type MapSettings, type UpdateSettings } from '@aleph/shared'

// Beside Chromium's own `Preferences` file, hence the name.
const FILE_NAME = 'app-preferences.json'

export interface Preferences {
  /** Settings › Storage › Record activity. On unless turned off. */
  recordActivity: boolean
  /** Settings › Shortcuts: the keys the user gave the global actions, by action. */
  keymap: Keymap
  /**
   * Settings › Connections (docs/plans/mcp-and-api.md): the MCP and the local
   * API, each off until turned on, and the token every caller shows.
   */
  connections: {
    mcp: boolean
    api: boolean
    token: string | null
    /** The name Aleph last wrote its entry under in Claude Desktop's settings, until Remove: a missing one was taken out (docs/plans/claude-desktop-setup.md). */
    claudeDesktopEntry: string | null
  }
  /**
   * Settings › Places (docs/plans/where-made.md): whether nodes record where
   * they're made, off until turned on, and how finely.
   */
  places: { on: boolean; precision: 'address' | 'neighbourhood' | 'city' }
  /**
   * Settings › Places › Map (docs/plans/map-section.md): whether the map
   * draws detail from the web, asked at its first open. This computer's,
   * beside Places' own switch: it says what this computer sends, and the
   * main process, which fetches, reads it.
   */
  map: MapSettings
  /**
   * Settings › Features (backlog 01a1ee41, your answers of 2026-11-18): the
   * Graph and the Map, each on unless turned off, on this computer alone.
   */
  features: Features
  /**
   * Settings › About › Updates (docs/plans/test-releases.md): whether a new
   * build downloads as soon as it is found, on unless turned off. This
   * computer's, read by the main process, which checks and downloads.
   */
  updates: UpdateSettings
}

const DEFAULTS: Preferences = {
  recordActivity: true,
  keymap: {},
  connections: { mcp: false, api: false, token: null, claudeDesktopEntry: null },
  places: { on: false, precision: 'neighbourhood' },
  map: MAP_SETTINGS_DEFAULT,
  features: FEATURES_DEFAULT,
  updates: UPDATE_SETTINGS_DEFAULT,
}

function read(appDataDir: string): Preferences {
  const path = join(appDataDir, FILE_NAME)
  if (!existsSync(path)) return { ...DEFAULTS }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    return {
      recordActivity: typeof raw['recordActivity'] === 'boolean' ? raw['recordActivity'] : DEFAULTS.recordActivity,
      keymap: splitKeymap(readKeymap(raw['keymap'])).global,
      connections: readConnections(raw['connections']),
      places: readPlaces(raw['places']),
      map: readMapSettings(raw['map']),
      features: readFeatures(raw['features']),
      updates: readUpdateSettings(raw['updates']),
    }
  } catch (err) {
    // A corrupt file falls back to the defaults; the next change rewrites it.
    console.warn('[preferences] the file can’t be read, so the defaults stand:', err instanceof Error ? err.message : err)
    return { ...DEFAULTS }
  }
}

function readConnections(raw: unknown): Preferences['connections'] {
  const c = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)
  return { mcp: c['mcp'] === true, api: c['api'] === true, token: text(c['token']), claudeDesktopEntry: text(c['claudeDesktopEntry']) }
}

function readPlaces(raw: unknown): Preferences['places'] {
  const p = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const precision = p['precision'] === 'address' || p['precision'] === 'city' ? p['precision'] : 'neighbourhood'
  return { on: p['on'] === true, precision }
}

/** The map's switch as written, or as a window sent it: anything else is unasked. */
export function readMapSettings(raw: unknown): MapSettings {
  const m = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    detail: m['detail'] === 'web' || m['detail'] === 'offline' ? m['detail'] : 'unasked',
    world: m['world'] === 'on' || m['world'] === 'off' ? m['world'] : 'unasked',
  }
}

/** The preferences, read once and kept; a change writes them through. */
export interface PreferenceStore {
  get(): Preferences
  set(patch: Partial<Preferences>): void
}

export function preferenceStore(appDataDir: string): PreferenceStore {
  let current: Preferences | null = null
  return {
    get: () => (current ??= read(appDataDir)),
    set: patch => {
      current = { ...(current ?? read(appDataDir)), ...patch }
      mkdirSync(appDataDir, { recursive: true })
      writeFileSync(join(appDataDir, FILE_NAME), `${JSON.stringify(current, null, 2)}\n`, 'utf8')
    },
  }
}
