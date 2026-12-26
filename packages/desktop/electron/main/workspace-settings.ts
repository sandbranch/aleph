// The workspace's own settings (docs/plans/workspace-settings.md): one file,
// `.aleph/settings.json` in the workspace folder, carried with it as
// Obsidian carries `.obsidian/`. It holds the workspace's name and emoji and
// every choice in Settings but the theme, the global keys and Record
// activity, which are this Mac's (docs/plans/v2-self-contained-workspace.md).
// The folder stays the user's: the file holds no database and no lock, and
// History versions the org file alone, so it is in no version.
//
// Each section is read on its own: one that isn't understood reads as its
// default and leaves the others, and a missing, half-written or foreign file
// reads as the defaults. A foreign file is JSON that is no object, or an
// object with keys none of which names a setting (`readSettingsFileJson`,
// backlog #1367); `{}` is the defaults. A write with no session open never
// replaces a file it could not read or found foreign: only a missing file
// counts as gone (backlog #1346). A file iCloud keeps online only (#1400)
// reads as unreadable, and is asked for. A section at its default isn't written.
// The file is stable sorted text, written to a temporary file renamed over the old one,
// so a sync never reads half of it. What a folder holds is kept once read,
// so a link's preview asks no disk; a write reads the file again, and a
// window's boot and its focus check it (`checkSettings` in
// `workspace-files.ts`), reading it when it moved.
//
// The workspace open in a session keeps its settings in its index (EA13c,
// docs/plans/ea13-devices-in-sync.md, §9), a row a setting, which the
// document between your devices keeps: the session registers its store
// (`keepSettingsIn`), and reads and writes go there. The file is then their
// copy in the folder, written by the computer that writes the files
// (`workspace-files.ts`). The open reads its zone before it registers the
// store, without a write (`fileZone`), and records one only after.

import type { Database } from 'better-sqlite3'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ONLINE_ONLY_CODE,
  placeholderByCode,
  DEFAULT_WORKSPACE_SETTINGS,
  hostTimeZone,
  isTimeZone,
  numbersOfLocale,
  readNumbersSettings,
  readAppearanceSettings,
  readCalendarSettings,
  readCalendarTagsSettings,
  readKeymap,
  readLibrarySettings,
  readPreviewSettings,
  readSidebarSettings,
  readTextSettings,
  settingsEqual,
  settingsFromLeaves,
  settingsLeaves,
  splitKeymap,
  type NumbersSettings,
  type WorkspaceSettings,
} from '@aleph/shared'
import { askAway, onlineOnlyFile, placeholderAt } from './workspace-folder.js'

export const SETTINGS_DIR = '.aleph'
const FILE_NAME = 'settings.json'

export function settingsPath(dir: string): string {
  return join(dir, SETTINGS_DIR, FILE_NAME)
}

const isRecord = (raw: unknown): raw is Record<string, unknown> => raw !== null && typeof raw === 'object' && !Array.isArray(raw)

/** A string kept, trimmed; anything else, or an empty one, is the default. */
const text = (raw: unknown): string | null => (typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null)

/** The settings `raw` holds, each section read on its own. */
export function readSettingsJson(raw: unknown): WorkspaceSettings {
  const o = isRecord(raw) ? raw : {}
  return {
    name: text(o['name']),
    emoji: text(o['emoji']),
    appearance: readAppearanceSettings(o['appearance']),
    text: readTextSettings(o['text']),
    calendar: readCalendarSettings(o['calendar']),
    calendarTags: readCalendarTagsSettings(o['calendarTags']),
    spellcheck: typeof o['spellcheck'] === 'boolean' ? o['spellcheck'] : DEFAULT_WORKSPACE_SETTINGS.spellcheck,
    previews: readPreviewSettings(o['previews']),
    // The global actions' keys are this Mac's (`preferences.ts`).
    shortcuts: splitKeymap(readKeymap(o['shortcuts'])).workspace,
    sidebar: readSidebarSettings(o['sidebar']),
    library: readLibrarySettings(o['library']),
    timeZone: isTimeZone(o['timeZone']) ? o['timeZone'] : null,
    numbers: readNumbersSettings(o['numbers']),
  }
}

/** The keys a settings file holds its settings under. */
const SETTING_KEYS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_WORKSPACE_SETTINGS))

/**
 * The settings a settings file's JSON holds, or null where the file is another
 * file's (V2's rule for the copies, backlog #1367): JSON that is no object, or
 * an object with keys none of which names a setting. `{}` holds the defaults,
 * and a setting's key whose value doesn't read is that setting at its default.
 */
export function readSettingsFileJson(raw: unknown): WorkspaceSettings | null {
  if (!isRecord(raw)) return null
  const keys = Object.keys(raw)
  return keys.length > 0 && !keys.some((key) => SETTING_KEYS.has(key)) ? null : readSettingsJson(raw)
}

/** What the folder's file holds now: its settings, no file, or a file that doesn't read (half a sync, a disk's fault) or is another file's. */
type SettingsFile = { kind: 'read'; settings: WorkspaceSettings } | { kind: 'missing' } | { kind: 'unreadable'; err: unknown }

function readSettingsFile(dir: string): SettingsFile {
  const path = settingsPath(dir)
  if (onlineOnlyFile(path)) {
    askAway(path, ONLINE_ONLY_CODE)
    return { kind: 'unreadable', err: Object.assign(new Error('its bytes are kept online only'), { code: ONLINE_ONLY_CODE }) }
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    // why: only a missing file is gone; any other failure is told apart, so no write replaces what it couldn't read. One under a sync service's placeholder (#1400, #1942) is one it couldn't read.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { kind: 'unreadable', err }
    const code = placeholderAt(path)
    if (code === null) return { kind: 'missing' }
    askAway(path, code)
    return { kind: 'unreadable', err: Object.assign(new Error(`${placeholderByCode(code)?.service ?? 'A sync service'} keeps it online only`), { code }) }
  }
  const settings = readSettingsFileJson(raw)
  // Another file's, which no write replaces either.
  return settings === null ? { kind: 'unreadable', err: new Error('it holds another file’s shape') } : { kind: 'read', settings }
}

/** The file's settings, or the defaults where it holds none that read. */
function readFile(dir: string): WorkspaceSettings {
  const file = readSettingsFile(dir)
  if (file.kind === 'unreadable') console.error(`[settings] ${settingsPath(dir)} could not be read; the defaults serve:`, file.err)
  return file.kind === 'read' ? file.settings : readSettingsJson(null)
}

/** The zone the folder's file records, read and never written; null where it records none or doesn't read. */
export function fileZone(dir: string): string | null {
  const file = readSettingsFile(dir)
  return file.kind === 'read' ? file.settings.timeZone : null
}

/** Each folder's settings, as last read or written. */
const known = new Map<string, WorkspaceSettings>()

/** Where an open session keeps a workspace's settings: its index (EA13c). */
export interface SettingsStore {
  read(): WorkspaceSettings
  write(next: WorkspaceSettings): void
  /** An edit made in the folder's file by hand, read now where this computer reads it. */
  check?(): void
}

const stores = new Map<string, SettingsStore>()

/** The session open on `dir` keeps its settings in `store`; null once it closes. */
export function keepSettingsIn(dir: string, store: SettingsStore | null): void {
  if (store === null) stores.delete(dir)
  else stores.set(dir, store)
}

/** Who hears that another device's settings reached a workspace's index: the windows. */
const takenListeners = new Set<(dir: string) => void>()

/** `fn` hears each workspace whose settings another device changed; the returned function stops it. */
export function onSettingsTaken(fn: (dir: string) => void): () => void {
  takenListeners.add(fn)
  return () => takenListeners.delete(fn)
}

/** Another device's settings reached the index of the workspace in `dir` (EA13c). */
export function settingsTaken(dir: string): void {
  for (const fn of takenListeners) fn(dir)
}

/** The workspace's settings, as its session or its folder holds them now; kept for the next ask. */
export function readWorkspaceSettings(dir: string): WorkspaceSettings {
  const store = stores.get(dir)
  store?.check?.()
  const settings = store?.read() ?? readFile(dir)
  known.set(dir, settings)
  return settings
}

/** The workspace's settings as last read or written; the file is read only on the first ask. */
export function workspaceSettings(dir: string): WorkspaceSettings {
  return known.get(dir) ?? readWorkspaceSettings(dir)
}

/** `value` with every object's keys in order; a list keeps its own. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  )
}

/** The file's text for `settings`: the sections that differ from their default. */
export function settingsFileText(settings: WorkspaceSettings): string {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(DEFAULT_WORKSPACE_SETTINGS) as Array<keyof WorkspaceSettings>) {
    if (!settingsEqual(settings[key], DEFAULT_WORKSPACE_SETTINGS[key])) out[key] = settings[key]
  }
  return `${JSON.stringify(sorted(out), null, 2)}\n`
}

/**
 * `change` made over the settings the folder holds now, and written; the
 * settings as they now stand. Each section `change` gives is taken whole and
 * read as the file's are. A change that changes nothing writes nothing. With
 * no session open, a file that doesn't read is left as it is, and the change
 * is answered over the defaults.
 */
export function updateWorkspaceSettings(dir: string, change: (now: WorkspaceSettings) => Partial<WorkspaceSettings>): WorkspaceSettings {
  const store = stores.get(dir)
  if (store !== undefined) {
    const now = store.read()
    const next = readSettingsJson({ ...now, ...change(now) })
    if (!settingsEqual(now, next)) store.write(next)
    known.set(dir, next)
    return next
  }
  const path = settingsPath(dir)
  const file = readSettingsFile(dir)
  const now = file.kind === 'read' ? file.settings : readSettingsJson(null)
  const next = readSettingsJson({ ...now, ...change(now) })
  if (file.kind === 'unreadable') {
    console.error(`[settings] ${path} could not be read; nothing is written over it`)
    return next
  }
  if (file.kind === 'missing' || !settingsEqual(now, next)) {
    // `.aleph/` inside the folder, never the folder itself, which a new workspace has made already (#1694).
    if (!existsSync(join(dir, SETTINGS_DIR))) mkdirSync(join(dir, SETTINGS_DIR))
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, settingsFileText(next), 'utf8')
    renameSync(tmp, path)
  }
  known.set(dir, next)
  return next
}

/** `patch` over the settings the folder holds, written; the settings as they now stand. */
export function writeWorkspaceSettings(dir: string, patch: Partial<WorkspaceSettings>): WorkspaceSettings {
  return updateWorkspaceSettings(dir, () => patch)
}

/**
 * The zone the workspace's files write every time in (docs/plans/home-time-zone.md):
 * the one its settings record, or, for a folder that records none (one made
 * in Emacs, the first open on a new Mac), `fallback`, recorded now: the Mac's
 * by default, the zone the open settled on for a session.
 */
export function homeTimeZone(dir: string, fallback: string = hostTimeZone()): string {
  return updateWorkspaceSettings(dir, (now) => (now.timeZone === null ? { timeZone: fallback } : {})).timeZone ?? fallback
}

/** A folder whose settings record no numbers records the Mac's, as the zone is recorded at an open. */
export function recordNumbers(dir: string, locale?: string): NumbersSettings {
  return updateWorkspaceSettings(dir, (now) => (now.numbers === null ? { numbers: numbersOfLocale(locale) } : {})).numbers ?? numbersOfLocale(locale)
}

/**
 * A folder with no settings yet (a new workspace, or one made elsewhere)
 * starts from the sections of the workspace open as it opens, `from`: its
 * name and emoji stay its own.
 */
export function seedWorkspaceSettings(dir: string, from: string): void {
  if (existsSync(settingsPath(dir))) return
  // As the open workspace's session holds them: its file follows a second later.
  const { name: _name, emoji: _emoji, ...sections } = readWorkspaceSettings(from)
  writeWorkspaceSettings(dir, sections)
}

// --- in the index (EA13c) -------------------------------------------------------

/** A setting's row: its path and its value, each as JSON with its keys in order. */
export interface SettingRow {
  key: string
  value: string
  updated_at: number
}

/** The rows `settings` makes: one a setting that differs from its default. */
export function settingsRows(settings: WorkspaceSettings, now: number): SettingRow[] {
  return settingsLeaves(settings).map(([path, value]) => ({ key: JSON.stringify(path), value: JSON.stringify(sorted(value)), updated_at: now }))
}

/** The settings `rows` hold, over the defaults, read as the file's are. */
export function settingsOfRows(rows: ReadonlyArray<Pick<SettingRow, 'key' | 'value'>>): WorkspaceSettings {
  const leaves: Array<readonly [string[], unknown]> = []
  for (const r of rows) {
    try {
      const path = JSON.parse(r.key) as unknown
      if (Array.isArray(path) && path.every((p) => typeof p === 'string')) leaves.push([path, JSON.parse(r.value) as unknown])
    } catch {
      // why: a row another build wrote in a shape this one can't parse leaves its setting at the default, and the row stays in the index as it was.
    }
  }
  return readSettingsJson(settingsFromLeaves(leaves))
}

/** The numbers the index records, read from their two rows alone (a typed formula asks at every save); null where it records none. */
export function numbersFromIndex(db: Database): NumbersSettings | null {
  const rows = db
    .prepare('SELECT key, value FROM workspace_settings WHERE key IN (?, ?)')
    .all(JSON.stringify(['numbers', 'decimalMark']), JSON.stringify(['numbers', 'separator'])) as SettingRow[]
  return settingsOfRows(rows).numbers
}

/** The settings the index holds. */
export function settingsFromIndex(db: Database): WorkspaceSettings {
  return settingsOfRows(db.prepare('SELECT key, value FROM workspace_settings').all() as SettingRow[])
}

/** The index's settings made `next`, writing only the rows that differ; whether any did. */
export function writeSettingsToIndex(db: Database, next: WorkspaceSettings, now: number): boolean {
  const want = new Map(settingsRows(next, now).map((r) => [r.key, r.value]))
  const have = new Map((db.prepare('SELECT key, value FROM workspace_settings').all() as SettingRow[]).map((r) => [r.key, r.value]))
  let changed = false
  db.transaction(() => {
    const remove = db.prepare('DELETE FROM workspace_settings WHERE key = ?')
    const put = db.prepare(
      'INSERT INTO workspace_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    )
    for (const key of have.keys()) {
      if (want.has(key)) continue
      remove.run(key)
      changed = true
    }
    for (const [key, value] of want) {
      if (have.get(key) === value) continue
      put.run(key, value, now)
      changed = true
    }
  })()
  return changed
}
