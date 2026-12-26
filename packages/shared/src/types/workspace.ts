import type { AncestorEntry } from './ancestor.js'
import { DEFAULT_APPEARANCE, DEFAULT_TEXT_SETTINGS, type AppearanceSettings, type TextSettings } from './appearance.js'
import type { Keymap } from './keymap.js'
import { DEFAULT_PREVIEW_SETTINGS, type PreviewSettings } from './link-preview.js'
import { DEFAULT_SIDEBAR_SETTINGS, type SidebarSettings } from './sidebar.js'
import { DEFAULT_LIBRARY_SETTINGS, type LibrarySettings } from './library-settings.js'
import { present } from '../present'
import type { CalendarLevel } from '../calendar-names.js'

/**
 * `opening`: the workspace's index is being built in the jobs process
 * (EA15b part 8, `docs/plans/ea15-the-budgets.md`): a first open with no
 * index, a rebuild. The window shows how far it has got (`progress`) and
 * the status flips to `ready` when it lands.
 *
 * `in_use`: the configured file is open in another copy of Aleph on this
 * machine (a dev build and the packaged app, say). Two writers on one org file
 * would each overwrite the other's edits, so the second one stops at setup.
 *
 * `unreadable`: the file exists and couldn't be loaded, even into a fresh
 * index. Aleph leaves it untouched and stops at setup, since writing the
 * index back would replace the notes with whatever the index held.
 */
export type WorkspaceStatusKind = 'ready' | 'opening' | 'missing' | 'not_configured' | 'in_use' | 'unreadable'

/** What a count counts (EA15d, docs/plans/ea15d-waiting-screens.md, decision 2): the word a status line says after it. */
export type CountUnit = 'nodes' | 'files' | 'changes'

/**
 * How far an `opening` workspace's job has got (EA15d, §4.1): its phase, and
 * a count where the phase has one whose loop is the phase's work, in `unit`.
 * Phase `base` is the wait for the workspace's base (#1378), counted in the
 * base's files while they arrive. The opening card's words are the window's
 * (`status-words.ts`).
 */
export interface OpeningProgress {
  phase: string
  done?: number
  total?: number
  unit?: CountUnit
}

export interface WorkspaceStatus {
  /** The workspace's `home.org`, when its folder holds one (EA12a). */
  path: string | null
  /** The workspace folder (null before adoption and on first run). */
  dir: string | null
  status: WorkspaceStatusKind
  /** With `opening`: how far the job has got. */
  progress?: OpeningProgress
  /** With `unreadable`, after a job that failed: the phase it stopped in (EA15d, §4.1). */
  failedIn?: string
  /** With `unreadable`: the file the open was refused for, when the failure card has words for its code (#2047). */
  unreadFile?: UnreadFile
  /**
   * Set once a move of the workspace's folder opened it where it stands now
   * (#1694): the path it was opened from. The window moves its tabs and recent
   * searches, kept by path, to the new one as it loads, unless the new path
   * has its own.
   */
  movedFrom?: string
}

/** Why a typed name left its workspace's folder as it was (`WorkspaceRenameResult`). */
export type WorkspaceRenameWhy =
  /** Another folder holds the name already. */
  | 'taken'
  /** The folder's parent can't be written. */
  | 'unwritable'
  /** The folder is a volume's root, or a link to the folder. */
  | 'unmovable'
  /** Nothing of the name can be a folder's. */
  | 'unnamable'
  /** The last save before the move failed: nothing moved, so no edit is left behind. */
  | 'unsaved'
  /** The system refused the move: `detail` holds its reason. */
  | 'failed'

/**
 * What renaming the open workspace did (docs/plans/rename-the-folder.md): its
 * name is set either way. `kept` with no `why` is a folder that already has the
 * name's form, or a name cleared.
 */
export interface WorkspaceRenameResult {
  folder: 'renamed' | 'kept'
  why?: WorkspaceRenameWhy
  /** With `failed`: the system's error code, or its message. */
  detail?: string
}

/** One entry in the workspace switcher's recent list. `path` is the
 *  workspace folder (`docs/plans/workspace-vault.md`). */
export interface RecentWorkspace {
  path: string
  /** The workspace's name: its own (`WorkspaceSettings.name`), else its folder's (`workspaceName`). */
  name: string
  /** Its emoji, from its settings; null for none. */
  emoji: string | null
  /** The parent folder, with the home directory shown as `~`. */
  displayDir: string
  /** Checked when the list is fetched; a moved folder stays listed but inert. */
  exists: boolean
  /** The workspace this launch has open (or tried to, when it is missing). */
  current: boolean
}

/**
 * A workspace as the app names it: the folder's own name — or, for a path
 * from before workspaces were folders, the file name without `.org`. The
 * path stays in the tooltips.
 */
export function workspaceName(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const file = i >= 0 ? path.slice(i + 1) : path
  return file.length > 4 && file.toLowerCase().endsWith('.org') ? file.slice(0, -4) : file
}

/**
 * The file was changed outside Aleph and the index reloaded from it, in
 * place (LR1, docs/plans/live-reload.md). Sent to every window, which reads
 * again what it shows, drops the undo steps that named the blocks changed,
 * and says so in a toast.
 */
export interface WorkspaceReload {
  /** The blocks whose headings changed outside Aleph: own lines, children, or gone. */
  changed: string[]
  /** How many headings changed: the toast's count. */
  headings: number
  /** Blocks changed on both sides: Aleph's text kept, the file's beside it as a copy. */
  conflicts: number
  /**
   * The rows that hold what changed, each with how many of its rows did: the
   * toast's "Show what changed" (your answer of 2026-11-13). Empty for a
   * reload of the whole folder, which can't name them.
   */
  places: ReloadPlace[]
  /** When it was reloaded, in ms: its History version is the one written outside Aleph then. */
  at: number
  /** The reload is a version of History's: this computer writes the files (EA13c). */
  versioned: boolean
}

/** A file or folder the session couldn't read (#1362): `path` as `s.unread` holds it ('' is the workspace folder), and the system's error code. */
export interface UnreadFile {
  path: string
  code: string
}

/** The code of a file iCloud keeps online only (#1363): macOS 13's hidden `.<name>.icloud` stands where the file was. */
export const CLOUD_ONLY_CODE = 'CLOUD_ONLY'

/** The code of a file Nextcloud keeps online only (#1942): its client's suffix mode puts `<name>.nextcloud` where the file was, on Linux and in the Mac's classic sync. */
export const NEXTCLOUD_ONLY_CODE = 'NEXTCLOUD_ONLY'

/** The code of a file ownCloud keeps online only (#1942): versions 2 to 6 of its client put `<name>.owncloud` where the file was. */
export const OWNCLOUD_ONLY_CODE = 'OWNCLOUD_ONLY'

/** The code of a file whose bytes a sync service keeps online only (#1399): macOS 14's dataless file, under its own name, which a read would download (TN3150). */
export const ONLINE_ONLY_CODE = 'ONLINE_ONLY'

/** A row a reload changed rows under, or whose text it changed: an item for a new Status line, a day for a new row in it. */
export interface ReloadPlace {
  blockId: string
  /** Its text, as a label. */
  label: string
  /** Its path, as a search result shows it. */
  ancestors: AncestorEntry[]
  /** How many of its rows came, changed or went (1 for a list only reordered). */
  rows: number
}

/** Settings › Calendar (VZ2, docs/plans/virtualization.md). */
export interface CalendarSettings {
  /** The days in one list, newest first, in place of a page per day. */
  continuous: boolean
}

export const DEFAULT_CALENDAR_SETTINGS: CalendarSettings = { continuous: false }

/** Calendar's settings as stored, read safely: what isn't understood falls back to the defaults. */
export function readCalendarSettings(raw: unknown): CalendarSettings {
  const r = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return { continuous: typeof r['continuous'] === 'boolean' ? r['continuous'] : DEFAULT_CALENDAR_SETTINGS.continuous }
}

/** The Calendar's levels, outermost first: a year stands one place under the Calendar, a month two, a day three. */
export const CALENDAR_LEVELS: readonly CalendarLevel[] = ['year', 'month', 'day']

/**
 * Settings › Calendar › Tags (docs/plans/calendar-tags.md): the tag every
 * year, every month and every day carries, each by its tag block's id, so a
 * rename keeps its level; null: none.
 */
export type CalendarTagsSettings = Record<CalendarLevel, string | null>

export const DEFAULT_CALENDAR_TAGS: CalendarTagsSettings = { year: null, month: null, day: null }

/** The levels' tags as stored, read safely: a level that names no id carries none. */
export function readCalendarTagsSettings(raw: unknown): CalendarTagsSettings {
  const r = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const id = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
  return { year: id(r['year']), month: id(r['month']), day: id(r['day']) }
}

/**
 * Settings › Workspace › Numbers (FX2, docs/plans/fx2-formula-rows.md 2.8):
 * the mark a number's decimals are read and shown with, and the mark between
 * a function's values. A comma mark leaves `;` the one choice for the
 * separator, so the pair never holds a comma twice.
 */
export interface NumbersSettings {
  decimalMark: '.' | ','
  separator: ';' | ','
}

/** The settings of a decimal mark: the separator the spreadsheets use with it, unless `separator` asks for the other with a point. */
export function numbersFor(decimalMark: '.' | ',', separator: ';' | ',' = ','): NumbersSettings {
  return { decimalMark, separator: decimalMark === ',' ? ';' : separator }
}

/** The numbers settings as stored, read safely: anything that isn't a mark reads as none (null), a lone mark as itself with its own separator. */
export function readNumbersSettings(raw: unknown): NumbersSettings | null {
  const r = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const mark = r['decimalMark']
  if (mark !== '.' && mark !== ',') return null
  const separator = r['separator']
  return numbersFor(mark, separator === ';' || separator === ',' ? separator : ',')
}

/**
 * The numbers a region writes: the decimal part of `Intl.NumberFormat` for
 * `locale`, a comma or else a point, with the separator that goes with it.
 */
export function numbersOfLocale(locale?: string): NumbersSettings {
  let mark = '.'
  try {
    mark = new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.'
  } catch {
    // why: Intl throws a RangeError for a locale tag it can't read; the point stands.
  }
  return numbersFor(mark === ',' ? ',' : '.')
}

/**
 * The workspace's own settings, kept in its folder and carried with it, in
 * `.aleph/settings.json` (docs/plans/workspace-settings.md): every choice in
 * Settings but the theme, the global keys and Record activity, which are
 * this Mac's (docs/plans/v2-self-contained-workspace.md). A section at its
 * default isn't written.
 */
export interface WorkspaceSettings {
  /** The workspace's name, standing apart from its folder's; null: the folder's. */
  name: string | null
  /** An emoji beside its name; null: none. */
  emoji: string | null
  /** Settings › Appearance › Colours: the chrome and the accent. */
  appearance: AppearanceSettings
  /** Settings › Appearance › Text: the face, the size and the page's width (E2). */
  text: TextSettings
  calendar: CalendarSettings
  /** Settings › Calendar › Tags: the tag each level's nodes carry. */
  calendarTags: CalendarTagsSettings
  /** Settings › Appearance › Spellcheck, in what you write. */
  spellcheck: boolean
  /** Settings › Previews (MD3). */
  previews: PreviewSettings
  /** Settings › Shortcuts (K2): the keys changed, by action. The global actions' are this Mac's, never here. */
  shortcuts: Keymap
  /** Settings › Sidebar: Recent's count, and the lists shown. */
  sidebar: SidebarSettings
  /** The Library's view, which no file holds (EA12c). */
  library: LibrarySettings
  /**
   * The zone the files write every time in, an IANA name
   * (docs/plans/home-time-zone.md); null until an open records the Mac's.
   */
  timeZone: string | null
  /**
   * Settings › Workspace › Numbers: the marks formulas and number lines are
   * read and shown with; null until an open records the Mac's region's.
   */
  numbers: NumbersSettings | null
}

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  name: null,
  emoji: null,
  appearance: DEFAULT_APPEARANCE,
  text: DEFAULT_TEXT_SETTINGS,
  calendar: DEFAULT_CALENDAR_SETTINGS,
  calendarTags: DEFAULT_CALENDAR_TAGS,
  spellcheck: false,
  previews: DEFAULT_PREVIEW_SETTINGS,
  shortcuts: {},
  sidebar: DEFAULT_SIDEBAR_SETTINGS,
  library: DEFAULT_LIBRARY_SETTINGS,
  timeZone: null,
  numbers: null,
}

/** Whether two settings, or two of their sections, hold the same: by value, an object's keys in any order. */
export function settingsEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => settingsEqual(x, b[i]))
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  const keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every((k) => Object.hasOwn(y, k) && settingsEqual(x[k], y[k]))
}

/** A plain object: followed into by the leaves below. */
const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** A setting a path names, and its value. */
export type SettingsLeaf = readonly [path: readonly string[], value: unknown]

/**
 * Settings as leaves (EA13c, docs/plans/ea13-devices-in-sync.md, §9): each
 * value a path names, an object followed into, a list or a plain value a
 * leaf, and a leaf at its default left out. The document between your
 * devices keeps a leaf a row, so two settings changed on two devices apart
 * both stand; one setting changed on both keeps the later.
 */
export function settingsLeaves(settings: unknown, defaults: unknown = DEFAULT_WORKSPACE_SETTINGS): SettingsLeaf[] {
  const out: SettingsLeaf[] = []
  const walk = (value: unknown, def: unknown, path: string[]) => {
    if (isPlainObject(value)) {
      for (const key of Object.keys(value).sort()) walk(value[key], isPlainObject(def) ? def[key] : undefined, [...path, key])
      return
    }
    if (def !== undefined && settingsEqual(value, def)) return
    out.push([path, value])
  }
  walk(settings, defaults, [])
  return out
}

/**
 * Settings from their leaves, over the defaults: `settingsLeaves`'s inverse.
 * A shorter path goes first, so a leaf inside one that another device set to
 * a plain value (a view set where the other cleared it) still stands.
 */
export function settingsFromLeaves(leaves: Iterable<SettingsLeaf>, defaults: unknown = DEFAULT_WORKSPACE_SETTINGS): Record<string, unknown> {
  const root = structuredClone(defaults) as Record<string, unknown>
  for (const [path, value] of [...leaves].sort((a, b) => a[0].length - b[0].length)) {
    if (path.length === 0) continue
    let at = root
    for (const key of path.slice(0, -1)) {
      if (!isPlainObject(at[key])) at[key] = {}
      at = at[key] as Record<string, unknown>
    }
    at[present(path.at(-1))] = value
  }
  return root
}

/** The name a workspace shows: its own, else its folder's. */
export function workspaceDisplayName(path: string, settings: WorkspaceSettings): string {
  return settings.name ?? workspaceName(path)
}

/** A device that shares the workspace, as Settings › Workspace lists it (EA13c, docs/plans/ea13-devices-in-sync.md, What you see). */
export interface WorkspaceDevice {
  id: string
  /** As the device names itself: a Mac's as Sharing shows it, another computer's its host name. */
  name: string
  kind: 'desktop' | 'phone'
  /** The computer this window runs on. */
  self: boolean
  /** When it was last heard from, in ms; null for never. */
  heardAt: number | null
  /** Running now: heard from within the last two minutes. */
  open: boolean
  /** It writes the folder's files. */
  writes: boolean
}

/** The workspace's devices, this computer first. */
export interface WorkspaceDevices {
  /** The platform's own word for the computer you're on: "This Mac", "This PC", "This computer". */
  thisComputer: string
  devices: WorkspaceDevice[]
}

/**
 * How full a month's days are, for the calendar picker (TASKS.md, Calendar
 * & dates, 2026-11-13): the rows under each day that has any, every level
 * down, by its day of the month, and the busiest day of the whole calendar.
 */
export interface DayRows {
  days: Array<[day: number, rows: number]>
  busiest: number
}
