import { historyScope } from './history-scope.js'
import { DEFAULT_WORKSPACE_SETTINGS, FEATURES_DEFAULT, MAP_SETTINGS_DEFAULT, type AddedPlace, type Features, type MapKept, type MapSettings, type WorkspaceRenameResult, type WorkspaceSettings, type WorldPlace, present } from '@aleph/shared'
import type { LongWriteProgress, OriginChange } from '@aleph/shared'
import { bridgeOrNone } from './bridge-or-none.js'
import type { ConnectionStep, KeepEstimate, KeepParts, KeepProgress, KeptPage, KeptPageRef, OwnTagRole, WorkspaceOp } from '@aleph/shared'
import type { ChangeSet, ChildPlace, ChildrenWindowRead, MadeUnder, ConvertedToClone, EntriesWindowRead, ListWindow, ClearedTemplateMark, RemovedValue, RemovedRow, ReboundValue, RebindText, MoveFill, OutlineEdit, OutlineEditAnswer, Clipping, InverseRelation, MapPin, KeepTrailRequest, KeptTrail, RelatedBlocks, ReplacedTag, RestoredBlock, ReplaceTrailPathRequest, ReplacedTrailPath, TrailAnswer, TrailRecord, WorkspaceReload, DayRows } from '@aleph/shared'
import type {
  BlockView,
  CaptureKeyStatus,
  CaptureDraft,
  LinkPreview,
  Keymap,
  HiddenBlockField,
  NodeVersion,
  OpenedVersion,
  RestoreReceipt,
  CalendarDay,
  FileNode,
  ActivityReport,
  RelabelReceipt,
  RenamedAsset,
  AssetStorageStats,
  TrashedAssets,
  SavedAsset,
  AddedTag,
  SemanticStatus,
  WorkspaceDevices,
  SetTagTaskResult,
  TagTaskInfo,
  TagTaskSetting,
  TaskBoxChange,
  TaskFieldSnapshot,
  RepeatReceipt,
  TrashEntry,
  TaskStateChange,
  InheritedTagField,
  SetTagExtendsResult,
  TagExtends,
  TaskState,
  PropertyValueCount,
  DeletedRendering,
  DissolvedLibraryNode,
  LibraryNodeUsage,
  PromotedAdhocKey,
  FieldCandidates,
  AddedTagSlotRow,
  TagContainerKind,
  AncestorEntry,
  Block,
  BlockKind,
  BlockProperty,
  FieldAddress,
  BlockReferences,
  BlockTag,
  BlockWithPlacement,
  NodeNames,
  CalendarPath,
  BoundFieldRow,
  DeletedTag,
  TagBackItem,
  TagUsage,
  GraphMembership,
  GraphFound,
  GraphNames,
  GraphOpen,
  GraphPlaces,
  GraphSlots,
  MissingRequiredProp,
  Placement,
  PropertyDefinition,
  PropertyDefinitionPatch,
  PropertyValue,
  ReferenceEntry,
  SearchQuery,
  TagColor,
  NamedTag,
  ClippingsTag,
  TagSchemaProperty,
  TagFieldSettingPatch,
  ThemePreference,
  UnlinkedMentions,
  RecentWorkspace,
  WorkspaceStatus,
  CopyRowsRequest,
  CopiedRows,
  PasteRowsRequest,
  PastedRows,
  PasteReceipt,
  DuplicateRowsRequest,
} from '@aleph/shared'
// Typed wrappers over the preload bridge, whose shape is `bridge.d.ts`.
//
// Components and hooks never call `invoke` directly — only this module does,
// and they reach it through `LocalDataService` (rule §1).
/**
 * Calls answered in this window, before the main process: quick capture's
 * draft (services/capture-draft.ts). Returns undefined for a call that isn't
 * its own.
 */
type LocalAnswers = (channel: string, args: Record<string, unknown> | undefined) => Promise<unknown> | undefined
let localAnswers: LocalAnswers | null = null

/** Answer some calls in this window (quick capture's draft); set once, at start. */
export function answerLocally(answers: LocalAnswers): void {
  localAnswers = answers
}

export function invoke<T>(channel: string, args?: Record<string, unknown>): Promise<T> {
  const local = localAnswers?.(channel, args)
  if (local !== undefined) return local as Promise<T>
  // A past version in view: the call answers from it (H2).
  const atVersion = historyScope()
  // A past version's reads come from git, slower than the index's.
  if (atVersion !== null) return answered(window.aleph.invoke<T>(channel, { ...(args ?? {}), atVersion }))
  if (BATCHED.has(channel)) return send<T>(channel, args)
  // The reads made before it in this tick go first: calls reach the main
  // process in the order made, so a read made before an edit never holds it
  // (P4, `DataVersion`'s edits).
  if (queued !== null) flush()
  return one<T>(channel, args)
}

// What a call's writes changed reaches the window as change sets (EA6,
// docs/plans/ea6-every-write-says-what-it-changed.md), and each answer says
// the last one sent while its call ran. An edit's bump lands every change set
// up to the last answer heard (`DataVersion`), so its own writes land in its
// commit, whichever of the answer and the change set came first.
let upToAnswered = 0

/** The last change set any answer heard so far named: an edit lands every change set up to it. */
export function answeredUpTo(): number {
  return upToAnswered
}

function noteAnswer(upTo: number | null | undefined): void {
  if (typeof upTo === 'number' && upTo > upToAnswered) upToAnswered = upTo
}

// Calls sent and not yet answered: the window's check of what it shows
// (`lib/shown-check.ts`) reads only once none are.
let inFlight = 0

/** How many calls are waiting for their answers. */
export function callsInFlight(): number {
  return inFlight
}

function answered<T>(call: Promise<T>): Promise<T> {
  inFlight++
  return call.finally(() => { inFlight-- })
}

/** One call, its answer's `upTo` noted. */
function one<T>(channel: string, args?: Record<string, unknown>): Promise<T> {
  if (typeof window.aleph.invokeAnswer !== 'function') return answered(window.aleph.invoke<T>(channel, args))
  return answered(window.aleph.invokeAnswer<T>(channel, args)).then((a) => {
    noteAnswer(a.upTo)
    return a.value
  })
}

// The reads a row makes as it mounts cross to the main process in one round trip per tick (2026-10-16): seven calls
// a row, and a day of the continuous calendar mounting a hundred rows sent seven hundred messages, whose answers each
// rendered on their own. Batched, they run in the order made and come back together. Only these: each is a read of
// the index, answered at once, so none holds the others back, as a search on the semantic worker would. A call alone
// in its tick goes as it always did. An open row's own reads joined them in EA6 (your answer of 2026-10-24): its tags,
// whether it can be ticked, its inverse relations, its tags' fields and whether it is in the trash, which Cmd+Opt+→
// sent one message each. Whether a row is a calendar block, and a search node's query, joined them in backlog #1835:
// alone they took 37 of the 88 trips a launch onto the Notebook made.
const BATCHED = new Set([
  'get_block',
  'get_block_properties',
  'get_rendering_count',
  'get_place_count',
  'get_reference_count',
  'is_clone_placement',
  'link_row_clone_of',
  'get_children',
  'get_child_under',
  'get_children_of',
  'read_children_windows',
  'get_list_counts',
  'get_block_breadcrumbs',
  'get_pinned_blocks',
  'get_block_tags',
  'can_tick',
  'get_inverse_relations',
  'get_tag_schema',
  'is_block_trashed',
  'made_under',
  'child_places',
  'preview_outline_edit',
  'is_calendar_block',
  'get_search_query',
])
interface Queued {
  channel: string
  args: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

let queued: Queued[] | null = null

function send<T>(channel: string, args?: Record<string, unknown>): Promise<T> {
  if (typeof window.aleph.invokeMany !== 'function') return one<T>(channel, args)
  return new Promise<T>((resolve, reject) => {
    if (queued === null) {
      queued = []
      queueMicrotask(flush)
    }
    queued.push({ channel, args: args ?? {}, resolve: resolve as (value: unknown) => void, reject })
  })
}

function flush(): void {
  const calls = queued ?? []
  queued = null
  // Sent already, by a call that couldn't wait for the tick's end.
  if (calls.length === 0) return
  if (calls.length === 1) {
    const only = present(calls[0])
    one(only.channel, only.args).then(only.resolve, only.reject)
    return
  }
  const { aleph } = window
  if (aleph.invokeMany === undefined) throw new Error('expected the bridge to batch calls')
  answered(aleph.invokeMany(calls.map((c) => [c.channel, c.args]))).then(
    ({ answers, upTo }) => {
      noteAnswer(upTo)
      calls.forEach((c, i) => {
        const a = answers[i]
        if (a?.ok === true) c.resolve(a.value)
        // Worded as a lone call's failure reads.
        else c.reject(new Error(`Error invoking remote method 'aleph:invoke': Error: ${a?.error ?? 'no answer'}`))
      })
    },
    (err: unknown) => { calls.forEach((c) => { c.reject(err) }) },
  )
}

/** Whether the window checks what it shows after each landing (EA6): the e2e harness's ALEPH_VERIFY_CHANGES. */
export function verifiesChanges(): boolean {
  return typeof window !== 'undefined' && bridgeOrNone()?.verifyChanges === true
}

/** What the window's check found it showed wrongly, for the e2e harness (EA6). */
export function reportChangeMiss(text: string): void {
  void bridgeOrNone()?.reportChangeMiss?.(text)?.catch(() => { /* why: a report to the e2e harness has no one to tell if it fails. */ })
}

/** What each write in the main process changed (EA6). Returns the unsubscribe. */
export function onGraphChanged(callback: (change: ChangeSet) => void): () => void {
  return window.aleph.onGraphChanged(callback)
}

/**
 * The index reloaded from a file changed outside Aleph (LR1,
 * docs/plans/live-reload.md). Returns the unsubscribe; a no-op with no bridge.
 */
export function onWorkspaceReloaded(callback: (reload: WorkspaceReload) => void): () => void {
  return bridgeOrNone()?.onWorkspaceReloaded?.(callback) ?? (() => {})
}

/**
 * The workspace's status changed: an opening workspace's progress, and its
 * landing (EA15b part 8a). Returns the unsubscribe; a no-op with no bridge.
 */
export function onWorkspaceStatusChanged(callback: (status: WorkspaceStatus) => void): () => void {
  return bridgeOrNone()?.onWorkspaceStatusChanged?.(callback) ?? (() => {})
}

/**
 * How far a large write of your own has got, and its end (EA15b part 3,
 * docs/plans/ea15-the-budgets.md). Returns the unsubscribe; a no-op with no
 * bridge.
 */
export function onLongWrite(callback: (progress: LongWriteProgress) => void): () => void {
  return bridgeOrNone()?.onLongWrite?.(callback) ?? (() => {})
}

/** Cancel the large write `id` (EA15d part 4): true when it takes the cancel; false with no bridge. */
export function cancelLongWrite(id: number): Promise<boolean> {
  return window.aleph.cancelLongWrite?.(id) ?? Promise.resolve(false)
}

/**
 * Hear the files in the folder the load leaves out (EA12a): the ones no
 * window had heard of as this one started, then each new one. Returns the
 * unsubscribe; a no-op with no bridge.
 */
export function onWorkspaceLeftOut(callback: (files: string[]) => void): () => void {
  const off = bridgeOrNone()?.onWorkspaceLeftOut?.(callback) ?? (() => {})
  void bridgeOrNone()?.takeLeftOutFiles?.().then(files => {
    if (files.length > 0) callback(files)
  })
  return off
}

/** Tabs and windows (W1, docs/plans/tabs-and-windows.md); no-ops under test, with no bridge. */
export function onNewTab(callback: () => void): () => void {
  return typeof window.aleph === 'undefined' ? () => {} : window.aleph.onNewTab(callback)
}

export function onCloseTab(callback: () => void): () => void {
  return typeof window.aleph === 'undefined' ? () => {} : window.aleph.onCloseTab(callback)
}

/** An aleph://id/<uuid> link opened outside the app (packages/shared/src/url-scheme.ts); a no-op with no bridge. */
export function onOpenBlock(callback: (blockId: string) => void): () => void {
  return typeof window.aleph === 'undefined' ? () => {} : window.aleph.onOpenBlock(callback)
}

/** The link the app was launched with, or one that came before this window could hear it; once. */
export function takeOpenUrl(): Promise<string | null> {
  return typeof window.aleph === 'undefined' ? Promise.resolve(null) : window.aleph.takeOpenUrl()
}

export async function windowId(): Promise<number | null> {
  try {
    return await window.aleph.windowId()
  } catch { // why: no bridge (a test) means no window id.
    return null
  }
}

/** File › New Window, from the palette (W1); a no-op with no bridge. */
export async function newWindow(): Promise<void> {
  await bridgeOrNone()?.newWindow?.()
}

export async function closeWindow(): Promise<void> {
  if (typeof window.aleph === 'undefined') return
  await window.aleph.closeWindow()
}

/** Quick capture (W2, docs/plans/tabs-and-windows.md): open its window. */
export async function openCapture(): Promise<void> {
  if (typeof window.aleph === 'undefined') return
  await window.aleph.openCapture()
}

/** The capture window is up: whether a capture waits for it. */
export function captureReady(): Promise<boolean> {
  return window.aleph.captureReady()
}

/** The capture's draft, as kept beside the workspace's index; null when there is none. */
export function captureDraft(): Promise<CaptureDraft | null> {
  return window.aleph.captureDraft()
}

/** Keep the capture's draft; null (or a blank one) removes it. */
export function saveCaptureDraft(draft: CaptureDraft | null): Promise<void> {
  return window.aleph.saveCaptureDraft(draft)
}

/** The capture is over: the window hides. */
export function captureDone(): Promise<void> {
  return window.aleph.captureDone()
}

/** Whether clicks at the pointer go through the capture window to the app below. */
export function captureMouse(through: boolean): Promise<void> {
  return window.aleph.captureMouse(through)
}

/** Whether the main process holds quick capture's global key. */
export async function captureKeyStatus(): Promise<CaptureKeyStatus | null> {
  if (typeof window.aleph === 'undefined') return null
  return window.aleph.captureKeyStatus()
}

/** The next capture begins. Returns the unsubscribe. */
export function onCaptureBegin(callback: () => void): () => void {
  return typeof window.aleph === 'undefined' ? () => {} : window.aleph.onCaptureBegin(callback)
}

/** A click elsewhere put the capture window away, its draft kept. Returns the unsubscribe. */
export function onCapturePause(callback: () => void): () => void {
  return typeof window.aleph === 'undefined' ? () => {} : window.aleph.onCapturePause(callback)
}

/** The app menu's "Settings…" (and its Cmd+,). Returns the unsubscribe. */
export function onOpenSettings(callback: () => void): () => void {
  try {
    return window.aleph.onOpenSettings(callback)
  } catch {
    // why: no bridge under test; the renderer's own listener still serves Cmd+,.
    return () => {}
  }
}

/** The Edit menu's Select All (and its Cmd+A). Returns the unsubscribe. */
export function onSelectAll(callback: () => void): () => void {
  try {
    return window.aleph.onSelectAll(callback)
  } catch {
    return () => {} // why: no bridge under test.
  }
}

/** The Edit menu's Paste as Clones (and its Shift+Cmd+V). Returns the unsubscribe. */
export function onPasteAsClones(callback: () => void): () => void {
  try {
    return window.aleph.onPasteAsClones(callback)
  } catch {
    return () => {} // why: no bridge under test.
  }
}

/** Run the window's own paste, as the Edit menu's Paste does. */
export async function triggerPaste(): Promise<void> {
  return window.aleph.triggerPaste()
}

/** An attachment's bytes into the workspace folder's assets/ (A1). */
export async function saveAsset(name: string, bytes: ArrayBuffer): Promise<SavedAsset> {
  return window.aleph.saveAsset(name, bytes)
}

/** The OS file dialog; each pick is copied into assets/ (A2). */
export async function pickAttachments(): Promise<SavedAsset[]> {
  return window.aleph.pickAttachments()
}

/** The Storage section's numbers (A3). */
export async function assetStorageStats(): Promise<AssetStorageStats> {
  return window.aleph.assetStorageStats()
}

/** Move every unused attachment to the OS trash; how many went, and each the OS refused (A3). */
export async function trashUnusedAssets(names: string[]): Promise<TrashedAssets> {
  return window.aleph.trashUnusedAssets(names)
}

/** Show attachments in the file manager, selected together (Clean up's refused files). */
export async function revealAssets(relPaths: string[]): Promise<void> {
  return window.aleph.revealAssets(relPaths)
}

/** Rename an attachment's file; every link to it follows (docs/plans/clones-pills-links.md). */
export async function renameAsset(relPath: string, newName: string): Promise<RenamedAsset> {
  return window.aleph.renameAsset(relPath, newName)
}

export async function openAsset(relPath: string): Promise<void> {
  await window.aleph.openAsset(relPath)
}

export async function revealAsset(relPath: string): Promise<void> {
  await window.aleph.revealAsset(relPath)
}

/** The saved width an image was resized to in this block, or null for the
 *  default. Keyed by block and path: one row can hold several images. */
export function getAssetWidth(blockId: string, path: string): Promise<number | null> {
  return invoke('get_asset_width', { blockId, path })
}

export function setAssetWidth(blockId: string, path: string, width: number | null): Promise<void> {
  return invoke('set_asset_width', { blockId, path, width })
}

export async function getWorkspaceStatus(): Promise<WorkspaceStatus> {
  return (await window.aleph.getWorkspaceStatus()) as WorkspaceStatus
}

export async function openWorkspaceDir(dir: string): Promise<void> {
  await window.aleph.openWorkspaceDir(dir)
}

export async function createWorkspace(dir: string): Promise<void> {
  await window.aleph.createWorkspace(dir)
}


export async function listRecentWorkspaces(): Promise<RecentWorkspace[]> {
  return window.aleph.listRecentWorkspaces()
}

export async function forgetRecentWorkspace(path: string): Promise<void> {
  await window.aleph.forgetRecentWorkspace(path)
}

export async function revealWorkspace(path: string): Promise<void> {
  await window.aleph.revealWorkspace(path)
}

/** Shows the last failed open's log, `startup-error.log`, in the file manager (EA15d). */
export async function revealStartupLog(): Promise<void> {
  await window.aleph.revealStartupLog()
}

// Open `url` in the OS default browser via the platform opener
// (`open` / `xdg-open` / `start`). Rejects anything that isn't
// http(s) on the Rust side. Callers should validate URL shape too.
export async function openUrl(url: string): Promise<void> {
  await window.aleph.openUrl(url)
}

// Tell the main process which appearance to give its native surfaces. Best
// effort on purpose: the window is already painted correctly by CSS, so a
// failure here is a mismatched scrollbar, never a broken screen.
/**
 * Keep a site's switch in Settings › Previews (MD3), or forget the site
 * (`null`), in the workspace's settings: the settings as they now stand;
 * null with no bridge.
 */
export async function setPreviewSite(site: string, answer: boolean | null): Promise<WorkspaceSettings | null> {
  if (typeof window.aleph === 'undefined') return null
  return window.aleph.setPreviewSite(site, answer)
}

/** Settings › Previews' switch: the settings as they now stand; null with no bridge. */
export async function setPreviewsOn(on: boolean): Promise<WorkspaceSettings | null> {
  if (typeof window.aleph === 'undefined') return null
  return window.aleph.setPreviewsOn(on)
}

/** A link's preview, fetched by the main process while previews show from its site (MD3). */
export async function linkPreview(url: string): Promise<LinkPreview | null> {
  try {
    return await window.aleph.linkPreview(url)
  } catch { // why: a preview that can't be fetched shows none.
    return null
  }
}

/** The main process forgets its read of `url`, so the card put back reads the page again. */
export async function forgetLinkPreview(url: string): Promise<void> {
  await bridgeOrNone()?.forgetLinkPreview?.(url)
}

/** The keys the person changed (K2); none under test, with no bridge. */
/** The keys, after a change made in another window (K2). Returns the unsubscribe; a no-op with no bridge. */
/** Settings › Places, this Mac's (docs/plans/where-made.md). */
export interface PlacesSettings {
  on: boolean
  precision: 'address' | 'neighbourhood' | 'city'
}

export async function getPlaces(): Promise<PlacesSettings | null> {
  return typeof bridgeOrNone()?.getPlaces === 'function' ? window.aleph.getPlaces() : null
}

export async function setPlaces(patch: Partial<PlacesSettings>): Promise<PlacesSettings | null> {
  return typeof bridgeOrNone()?.setPlaces === 'function' ? window.aleph.setPlaces(patch) : null
}

/** The Map's switch for the web's detail, this Mac's (docs/plans/map-section.md); unasked with no bridge. */
export async function getMapSettings(): Promise<MapSettings> {
  return typeof bridgeOrNone()?.getMapSettings === 'function' ? window.aleph.getMapSettings() : MAP_SETTINGS_DEFAULT
}

export async function setMapSettings(patch: Partial<MapSettings>): Promise<MapSettings> {
  return typeof bridgeOrNone()?.setMapSettings === 'function' ? window.aleph.setMapSettings(patch) : { ...MAP_SETTINGS_DEFAULT, ...patch }
}

/** Settings › Features, this computer's (your answers of 2026-11-18); both on with no bridge. */
export async function getFeatures(): Promise<Features> {
  return typeof bridgeOrNone()?.getFeatures === 'function' ? window.aleph.getFeatures() : FEATURES_DEFAULT
}

export async function setFeatures(patch: Partial<Features>): Promise<Features> {
  return typeof bridgeOrNone()?.setFeatures === 'function' ? window.aleph.setFeatures(patch) : { ...FEATURES_DEFAULT, ...patch }
}

/** A change to the features in any window. Returns the unsubscribe; a no-op with no bridge. */
export function onFeaturesChanged(callback: (features: Features) => void): () => void {
  return typeof bridgeOrNone()?.onFeaturesChanged === 'function' ? window.aleph.onFeaturesChanged(callback) : () => {}
}

/** A change to the map's switch in any window. Returns the unsubscribe; a no-op with no bridge. */
export function onMapSettingsChanged(callback: (settings: MapSettings) => void): () => void {
  return typeof bridgeOrNone()?.onMapSettingsChanged === 'function' ? window.aleph.onMapSettingsChanged(callback) : () => {}
}

/** What this Mac keeps of the map's pieces, and its clearing. */
export async function mapKept(): Promise<MapKept> {
  return typeof bridgeOrNone()?.mapKept === 'function' ? window.aleph.mapKept() : { pieces: 0, bytes: 0 }
}

/** Whether the web was out of reach at the map's last ask, and each change of it (part 5). */
export async function mapOffline(): Promise<boolean> {
  return typeof bridgeOrNone()?.mapOffline === 'function' ? window.aleph.mapOffline() : false
}

export function onMapOffline(callback: (offline: boolean) => void): () => void {
  return typeof bridgeOrNone()?.onMapOffline === 'function' ? window.aleph.onMapOffline(callback) : () => {}
}

/** Places of the world a search names, near the map's centre (part 4); none with no bridge or before the yes. */
export async function searchWorld(query: string, near: { lat: number; lon: number } | null): Promise<WorldPlace[]> {
  return typeof bridgeOrNone()?.searchWorld === 'function' ? window.aleph.searchWorld(query, near) : []
}

/** A place of the world added to yours: its id, and the blocks the add made. */
export function addWorldPlace(pick: WorldPlace): Promise<AddedPlace> {
  return window.aleph.addWorldPlace(pick)
}

export async function clearMapKept(): Promise<MapKept> {
  return typeof bridgeOrNone()?.clearMapKept === 'function' ? window.aleph.clearMapKept() : { pieces: 0, bytes: 0 }
}

/** The window's reading of where the Mac is, for the rows it makes next. */
export async function placeReading(reading: { lat: number; lon: number; accuracy: number }): Promise<void> {
  if (typeof bridgeOrNone()?.placeReading === 'function') await window.aleph.placeReading(reading)
}

/** A place named where you stand (Home, Work). */
export function namePlaceHere(name: string): Promise<string> {
  return window.aleph.namePlaceHere(name)
}

/** Open the system's pane that lets Aleph read where the computer is; false where there is none. */
export function openLocationSettings(): Promise<boolean> {
  return window.aleph.openLocationSettings()
}

/** Where a node was made: its place and the places above it, finest first. */
export function getMadeIn(id: string): Promise<Array<{ id: string; name: string }>> {
  return invoke<Array<{ id: string; name: string }>>('get_made_in', { id })
}

/** Each place asked and the places above it, finest first, by the place's id. */
export function getPlaceChains(ids: readonly string[]): Promise<Record<string, Array<{ id: string; name: string }>>> {
  return invoke<Record<string, Array<{ id: string; name: string }>>>('get_place_chains', { ids })
}

export function getNamedPlaces(): Promise<Array<{ id: string; name: string; radius: number; quiet: boolean }>> {
  return invoke<Array<{ id: string; name: string; radius: number; quiet: boolean }>>('get_named_places', {})
}

export function setPlaceQuiet(id: string, quiet: boolean): Promise<void> {
  return invoke<undefined>('set_place_quiet', { id, quiet })
}

/** Keep page's size before you commit (docs/plans/keep-page.md). */
export function keepPageEstimate(url: string): Promise<KeepEstimate> {
  return window.aleph.keepPageEstimate(url)
}

/** Keeps a page: each part read from the web, the kept page made, your row linked to it. */
export function keepPage(request: { url: string; title: string; parts: KeepParts }): Promise<KeptPage> {
  return window.aleph.keepPage(request)
}

/** A site's icon as a data URL, while previews show from it, or null (docs/plans/web-link-pill.md). */
export function siteIcon(site: string): Promise<string | null> {
  return window.aleph.siteIcon(site)
}

/** The kept pages of an address, the newest first (docs/plans/web-link-pill.md). */
export function keptPagesOf(url: string): Promise<KeptPageRef[]> {
  return window.aleph.keptPagesOf(url)
}

export function onKeepPageProgress(callback: (progress: KeepProgress) => void): () => void {
  return typeof bridgeOrNone()?.onKeepPageProgress === 'function' ? window.aleph.onKeepPageProgress(callback) : () => {}
}

/** A connection's write, for the window's undo. */
export function onConnectionStep(callback: (step: ConnectionStep) => void): () => void {
  return typeof bridgeOrNone()?.onConnectionStep === 'function' ? window.aleph.onConnectionStep(callback) : () => {}
}

/** A connection's step undone (as you, `app` null) or redone (as its app). */
export async function applyConnectionOps(ops: WorkspaceOp[], app: string | null): Promise<string[]> {
  return invoke<string[]>('apply_connection_ops', { ops, app })
}

export function onKeymapChanged(callback: (keymap: Keymap) => void): () => void {
  return typeof window.aleph === 'undefined' || typeof window.aleph.onKeymapChanged !== 'function'
    ? () => {}
    : window.aleph.onKeymapChanged(callback)
}

/**
 * The workspace's own settings as the window boots, synchronously, so they
 * apply before the first paint (docs/plans/v2-self-contained-workspace.md);
 * the defaults with no bridge.
 */
export function workspaceSettingsSync(): WorkspaceSettings {
  try {
    return bridgeOrNone()?.workspaceSettingsSync?.() ?? { ...DEFAULT_WORKSPACE_SETTINGS }
  } catch { // why: unreadable settings give the defaults.
    return { ...DEFAULT_WORKSPACE_SETTINGS }
  }
}

/**
 * The workspace's own settings (docs/plans/workspace-settings.md), read again
 * from its folder; null with no bridge, or when the read failed, so the
 * window keeps what it has.
 */
export async function getWorkspaceSettings(): Promise<WorkspaceSettings | null> {
  if (typeof bridgeOrNone()?.getWorkspaceSettings !== 'function') return null
  try {
    return await window.aleph.getWorkspaceSettings()
  } catch { // why: unreadable settings give none.
    return null
  }
}

export async function setWorkspaceSettings(patch: Partial<WorkspaceSettings>): Promise<WorkspaceSettings | null> {
  if (typeof bridgeOrNone()?.setWorkspaceSettings !== 'function') return null
  return window.aleph.setWorkspaceSettings(patch)
}

/** The workspace renamed `name`, its folder with it where it can (#1694); null with no bridge. */
export async function renameWorkspace(name: string | null): Promise<WorkspaceRenameResult | null> {
  if (typeof bridgeOrNone()?.renameWorkspace !== 'function') return null
  return (await window.aleph.renameWorkspace?.(name)) ?? null
}

/** A change to them in any window. Returns the unsubscribe; a no-op with no bridge. */
export function onWorkspaceSettingsChanged(callback: (settings: WorkspaceSettings) => void): () => void {
  return typeof bridgeOrNone()?.onWorkspaceSettingsChanged !== 'function' ? () => {} : window.aleph.onWorkspaceSettingsChanged(callback)
}

export async function getKeymap(): Promise<Keymap> {
  try {
    return await window.aleph.getKeymap()
  } catch { // why: no readable keymap means the defaults apply.
    return {}
  }
}

export async function setKeymap(keymap: Keymap): Promise<void> {
  // No bridge under test: the keys stay in the session.
  if (typeof window.aleph === 'undefined') return
  await window.aleph.setKeymap(keymap)
}

/** The theme set in any window (W1). Returns the unsubscribe; a no-op with no bridge. */
export function onThemeChanged(callback: (preference: string) => void): () => void {
  return typeof window.aleph === 'undefined' || typeof window.aleph.onThemeChanged !== 'function'
    ? () => {}
    : window.aleph.onThemeChanged(callback)
}

/**
 * A theme switch begins: the other windows take it, and this one gets the
 * scheme to paint (Auto's resolved) and whether a native material sits
 * behind it. With no bridge, the page's own media query answers.
 */
export async function beginTheme(preference: ThemePreference): Promise<{ scheme: 'light' | 'dark'; material: boolean }> {
  try {
    const begun = await bridgeOrNone()?.beginTheme?.(preference)
    if (begun !== undefined) return begun
  } catch {
    // why: fall through to the page's own answer.
  }
  const dark = preference === 'dark' || (preference === 'system' && (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false))
  return { scheme: dark ? 'dark' : 'light', material: false }
}

export async function setNativeTheme(preference: ThemePreference): Promise<void> {
  try {
    await window.aleph.setTheme(preference)
  } catch {
    // why: older preload, or no bridge at all under test.
  }
}

export async function getPlacementCount(id: string): Promise<number> {
  return invoke<number>('get_placement_count', { id })
}

export async function getRenderingCount(id: string): Promise<number> {
  return invoke<number>('get_rendering_count', { id })
}

export async function getPlaceCount(id: string): Promise<number> {
  return invoke<number>('get_place_count', { id })
}

export async function getReferenceCount(id: string): Promise<number> {
  return invoke<number>('get_reference_count', { id })
}

export async function isClonePlacement(placementId: string): Promise<boolean> {
  return invoke<boolean>('is_clone_placement', { placementId })
}

export async function linkRowCloneOf(blockId: string, target: string): Promise<string | null> {
  return invoke<string | null>('link_row_clone_of', { blockId, target })
}

export async function getBlock(id: string): Promise<Block> {
  return invoke<Block>('get_block', { id })
}

export async function existingBlocks(ids: string[]): Promise<string[]> {
  return invoke<string[]>('existing_blocks', { ids })
}

export async function linkUnlinkedMention(sourceBlockId: string, targetBlockId: string): Promise<Block> {
  return invoke<Block>('link_unlinked_mention', { sourceBlockId, targetBlockId })
}

export async function createBlock(
  content: string,
  blockType: string | null,
  parentId: string | null,
  position: string,
  opts: { origin?: string; after?: string; before?: string } = {},
): Promise<BlockWithPlacement> {
  return invoke<BlockWithPlacement>('create_block', {
    content,
    blockType,
    parentId,
    position,
    ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
    ...(opts.after !== undefined ? { after: opts.after } : {}),
    ...(opts.before !== undefined ? { before: opts.before } : {}),
  })
}

export async function updateBlock(
  id: string,
  content: string,
  blockType: string | null,
  opts: UpdateBlockOpts = {},
): Promise<Block> {
  const labels = opts.labelsLater === true ? 'later' : opts.keepLabels === true ? 'keep' : 'now'
  // An origin the write sets (F6): sent only then, null to clear it.
  return invoke<Block>('update_block', { id, content, blockType, labels, ...(opts.origin !== undefined ? { origin: opts.origin.after } : {}) })
}

/**
 * A text write's options. `labelsLater`: a typing save, whose rename the
 * labels follow once the edit ends, at `settleLabels`
 * (docs/plans/other-names.md). `keepLabels`: undo's write, which puts the
 * labels back itself (`restoreLabels`). `origin`: the block's origin the
 * write sets, exactly: a paste that fills an empty row, its undo putting
 * back what it was (docs/plans/mcp-and-api.md, F6).
 */
export interface UpdateBlockOpts {
  labelsLater?: boolean
  keepLabels?: boolean
  origin?: OriginChange
}

/** What the last write of `id`'s text relabelled, taken once (docs/plans/clones-pills-links.md). */
export async function takeRelabelReceipt(id: string): Promise<RelabelReceipt | null> {
  return invoke<RelabelReceipt | null>('take_relabel_receipt', { id })
}

/** Put back what a rename's relabel changed. */
export async function restoreLabels(receipt: RelabelReceipt): Promise<void> {
  return invoke<undefined>('restore_labels', { receipt })
}

// A node's other names (docs/plans/other-names.md), and the labels a typed
// rename defers to the edit's end.

export async function settleLabels(id: string): Promise<RelabelReceipt | null> {
  return invoke<RelabelReceipt | null>('settle_labels', { id })
}

/** Another device's text for `id`, kept beside the row as a copy: the typing in it stands (EA13b). */
export async function keepDeviceText(id: string, text: string): Promise<string | null> {
  return invoke<string | null>('keep_device_text', { id, text })
}

export async function mayHaveOtherNames(id: string): Promise<boolean> {
  return invoke<boolean>('may_have_other_names', { id })
}

export async function setOtherNames(
  id: string,
  names: string[],
  renamed: Array<{ from: string; to: string }>,
): Promise<string[]> {
  return invoke<string[]>('set_other_names', { id, names, renamed })
}

export async function makeMainName(id: string, name: string): Promise<NodeNames> {
  return invoke<NodeNames>('make_main_name', { id, name })
}

export async function restoreNames(id: string, content: string, names: string[]): Promise<NodeNames> {
  return invoke<NodeNames>('restore_names', { id, content, names })
}

export async function getChildren(
  parentId: string | null,
): Promise<BlockWithPlacement[]> {
  return invoke<BlockWithPlacement[]>('get_children', { parentId })
}

export async function getChildUnder(parentId: string, blockId: string): Promise<BlockWithPlacement | null> {
  return invoke<BlockWithPlacement | null>('get_child_under', { parentId, blockId })
}

export async function getChildrenOf(
  parentIds: Array<string | null>,
): Promise<BlockWithPlacement[][]> {
  return invoke<BlockWithPlacement[][]>('get_children_of', { parentIds })
}

/** Each list's count of its rows and its tasks, by its block (EA10). */
export async function getListCounts(ids: string[]): Promise<Record<string, { children: number; tasks: { done: number; total: number } }>> {
  return invoke<Record<string, { children: number; tasks: { done: number; total: number } }>>('get_list_counts', { ids })
}

/**
 * Hold the row you're typing in shown under its filtered list, or let it go
 * (`row` null): docs/plans/view-filter.md.
 */
export async function holdFilterRow(list: string, row: string | null): Promise<void> {
  await invoke<undefined>('hold_filter_row', { list, row })
}

/** A filtered list's count of the rows its filter matches, of all its rows; the Library's of its orphans alone with `orphansOnly`. */
export async function getListFilterCounts(list: string, orphansOnly = false): Promise<{ matched: number; total: number } | null> {
  return invoke<{ matched: number; total: number } | null>('get_list_filter_counts', { list, orphansOnly })
}

/** Windows of several nodes' rows, each with its list's length (EA10). */
export async function readChildrenWindows(reads: ChildrenWindowRead[]): Promise<ListWindow[]> {
  return invoke<ListWindow[]>('read_children_windows', { reads })
}

/** How many rows opening `blockIds` shows: their children and field values (the expansion guard). */
export async function countRowsUnder(blockIds: string[]): Promise<number> {
  return invoke<number>('count_rows_under', { blockIds })
}

/** Which of `placementIds` sit in the page of `rootId`, mounted or not (Collapse All). */
export async function placementsUnder(rootId: string, placementIds: string[]): Promise<string[]> {
  return invoke<string[]>('placements_under', { rootId, placementIds })
}

export async function createPlacement(blockId: string, parentId: string | null, position: string, isReference?: boolean, placementId?: string): Promise<Placement> {
  return invoke<Placement>('create_placement', { blockId, parentId, position, isReference, placementId })
}

/** Bring back on… (backlog #128): the node placed last on that day; null when it stands there already. */
export async function placeOnDay(blockId: string, year: number, month: number, day: number): Promise<Placement | null> {
  return invoke<Placement | null>('place_on_day', { blockId, year, month, day })
}

export async function movePlacement(
  placementId: string,
  newParentId: string | null,
  newPosition: string,
  undoingPromotion = false,
  restoringLibrary = false,
  fill: MoveFill = {},
): Promise<Placement> {
  return invoke<Placement>('move_placement', { placementId, newParentId, newPosition, undoingPromotion, restoringLibrary, ...fill })
}

/** The lists under `parentIds` as they would read after `edit`, which the main process rolls back (P4, read ahead); null when refused. */
export async function previewOutlineEdit(edit: OutlineEdit, parentIds: Array<string | null>): Promise<BlockWithPlacement[][] | null> {
  return invoke<BlockWithPlacement[][] | null>('preview_outline_edit', { edit, parentIds })
}

/** Every live row under a block, whatever its view leaves out of its list: what a merge moves. */
export async function childPlaces(parentId: string): Promise<ChildPlace[]> {
  return invoke<ChildPlace[]>('child_places', { parentId })
}

/** What a row made under each block takes from its tags (P4, read ahead): null where it takes nothing. */
export async function madeUnder(ids: string[]): Promise<Record<string, MadeUnder | null>> {
  return invoke<Record<string, MadeUnder | null>>('made_under', { ids })
}

/**
 * A row's gesture as the window made it at the key (P4,
 * docs/plans/p4-instant-row-move.md): one transaction, refused whole.
 */
export async function applyOutlineEdit(edit: OutlineEdit): Promise<OutlineEditAnswer> {
  return invoke<OutlineEditAnswer>('apply_outline_edit', { edit })
}

// The Library files itself (O7, docs/plans/o7-home-and-library.md).

/** Delete one rendering: detach it, or trash the node when it was its last place. */
/** A selection's Delete in one call: each rendering's answer, null for one gone already. */
export async function deleteRenderings(placementIds: string[]): Promise<Array<DeletedRendering | null>> {
  return invoke<Array<DeletedRendering | null>>('delete_renderings', { placementIds })
}

/** Several blocks to the trash, and back, in one call each: a selection's Delete redone and undone. */
export async function trashBlocks(blockIds: string[]): Promise<void> {
  return invoke<undefined>('trash_blocks', { blockIds })
}

export async function restoreBlocks(blockIds: string[]): Promise<void> {
  return invoke<undefined>('restore_blocks', { blockIds })
}

export async function deleteRendering(placementId: string): Promise<DeletedRendering> {
  return invoke<DeletedRendering>('delete_rendering', { placementId })
}

/** A row taken away for good, made again as it was: an undo's. */
export async function restoreRemovedRow(row: RemovedRow): Promise<void> {
  return invoke<undefined>('restore_removed_row', { row })
}

/** Delete a Library row, leaving plain text where it was used. */
export async function dissolveLibraryNode(blockId: string): Promise<DissolvedLibraryNode> {
  return invoke<DissolvedLibraryNode>('dissolve_library_node', { blockId })
}

export async function undissolveLibraryNode(receipt: DissolvedLibraryNode): Promise<void> {
  return invoke<undefined>('undissolve_library_node', { receipt })
}

// Rows on the clipboard (docs/plans/rows-on-the-clipboard.md).

/**
 * A copy or cut of selected rows, as its clipboard flavours. Synchronous: a
 * copy event sets its data before it returns.
 */
export function copyRowsSync(request: CopyRowsRequest): CopiedRows {
  const atVersion = historyScope()
  return window.aleph.copyRowsSync(atVersion === null ? request : { ...request, atVersion })
}

/** Put the clipboard's rows at `request.target`, in one transaction. */
export async function pasteRows(request: PasteRowsRequest): Promise<PastedRows> {
  return invoke<PastedRows>('paste_rows', { request })
}

/** Take a paste or a Duplicate back. */
export async function undoPasteRows(receipt: PasteReceipt): Promise<void> {
  return invoke<undefined>('undo_paste_rows', { receipt })
}

/** Put a paste back with the same IDs; returns the receipt with the placements it made afresh. */
export async function redoPasteRows(receipt: PasteReceipt): Promise<PasteReceipt> {
  return invoke<PasteReceipt>('redo_paste_rows', { receipt })
}

/** Copies of the rows, each sibling run's right after it. */
export async function duplicateRows(request: DuplicateRowsRequest): Promise<PastedRows> {
  return invoke<PastedRows>('duplicate_rows', { request })
}

/** What deleting a Library row would touch, for its warning. */
export async function libraryNodeUsage(blockId: string): Promise<LibraryNodeUsage> {
  return invoke<LibraryNodeUsage>('library_node_usage', { blockId })
}

/** A node made from an @-mention, filed in the Library as a link target. */
export async function createLinkTarget(content: string): Promise<BlockWithPlacement> {
  return invoke<BlockWithPlacement>('create_link_target', { content })
}

export async function createSourceSearch(defId: string): Promise<BlockWithPlacement | null> {
  return invoke<BlockWithPlacement | null>('create_source_search', { defId })
}


export async function getBlockReferences(
  blockId: string,
  mentionsLimit: number,
  mentionsOffset: number,
  clonesLimit: number,
  clonesOffset: number,
  propertyLimit: number,
  propertyOffset: number,
  currentParentId: string | null,
): Promise<BlockReferences> {
  return invoke<BlockReferences>('get_block_references', {
    blockId,
    mentionsLimit,
    mentionsOffset,
    clonesLimit,
    clonesOffset,
    propertyLimit,
    propertyOffset,
    currentParentId,
  })
}

export async function getUnlinkedMentions(
  blockId: string,
  limit: number,
  offset: number,
): Promise<UnlinkedMentions> {
  return invoke<UnlinkedMentions>('get_unlinked_mentions', { blockId, limit, offset })
}

/** Whether one of `ids` is an unlinked mention of `blockId` now, or the page itself (EA9). */
export async function mentionsUnlinked(blockId: string, ids: string[]): Promise<boolean> {
  return invoke<boolean>('mentions_unlinked', { blockId, ids })
}

export async function convertToClone(
  containerPlacementId: string,
  referencedBlockId: string,
  asReference?: boolean,
): Promise<ConvertedToClone> {
  return invoke<ConvertedToClone>('convert_to_clone', { containerPlacementId, referencedBlockId, asReference })
}

export async function reifyPlacementToWrapper(
  placementId: string,
): Promise<BlockWithPlacement> {
  return invoke<BlockWithPlacement>('reify_placement_to_wrapper', { placementId })
}

export async function trashBlock(blockId: string): Promise<void> {
  return invoke<undefined>('trash_block', { blockId })
}

export async function pinBlock(blockId: string): Promise<Placement> {
  return invoke<Placement>('pin_block', { blockId })
}

export async function unpinBlock(blockId: string): Promise<void> {
  await invoke<undefined>('unpin_block', { blockId })
}

export async function getPinnedBlocks(): Promise<BlockWithPlacement[]> {
  return invoke<BlockWithPlacement[]>('get_pinned_blocks')
}

export async function removePlacement(placementId: string): Promise<void> {
  return invoke<undefined>('remove_placement', { placementId })
}

export async function restoreBlock(blockId: string): Promise<RestoredBlock> {
  return invoke<RestoredBlock>('restore_block', { blockId })
}

/**
 * The rows of a tag's Templates a block keeps out, put back on its record by
 * the undo of the tag coming on afresh (docs/plans/template-rows-you-delete.md).
 */
export async function restoreTemplateDeclines(blockId: string, sources: readonly string[]): Promise<void> {
  return invoke<undefined>('restore_template_declines', { blockId, sources })
}

/** A made row an undo takes away: for good, its rows held for a redo, or to the trash when something else holds it. */
export async function takeAwayMade(blockId: string): Promise<'taken' | 'trashed'> {
  return invoke<'taken' | 'trashed'>('take_away_made', { blockId })
}

/** The Trash's windows, each its entries from its start, newest first, with how many it lists (EA10). */
export async function readTrashWindows(windows: ReadonlyArray<readonly [number, number]>): Promise<Array<ListWindow<TrashEntry>>> {
  return invoke<Array<ListWindow<TrashEntry>>>('read_trash_windows', { windows })
}

/** Trashed blocks gone for good: not undoable. */
export async function deleteForGood(ids: string[]): Promise<void> {
  return invoke<undefined>('delete_for_good', { ids })
}

export async function emptyTrash(): Promise<void> {
  return invoke<undefined>('empty_trash')
}

/** Set a block's note (O6). Returns the note as stored, normalised. */
export async function setBlockNote(id: string, note: string): Promise<string> {
  return invoke<string>('set_block_note', { id, note })
}

/**
 * A block's checkbox (O8). Resolves to the parents it sits under, and the
 * fields a tag maps the box onto as they were (T9).
 */
export async function setTaskState(id: string, state: TaskState | null): Promise<TaskStateChange> {
  return invoke<TaskStateChange>('set_task_state', { id, state })
}

/** Put fields back as a tick found them: its undo (T9). */
/** Put back what a repeating tick moved (docs/plans/datetime.md, DT3). */
export async function undoRepeat(receipt: RepeatReceipt): Promise<void> {
  return invoke<undefined>('undo_repeat', { receipt })
}

export async function restoreTaskFields(snapshots: TaskFieldSnapshot[]): Promise<void> {
  return invoke<undefined>('restore_task_fields', { snapshots })
}

/** A tag's task rows (T9, docs/plans/t9-tag-driven-tasks.md). */
export async function getTagTask(tagId: string): Promise<TagTaskInfo> {
  return invoke<TagTaskInfo>('get_tag_task', { tagId })
}

export async function setTagTask(tagId: string, setting: TagTaskSetting | null): Promise<SetTagTaskResult> {
  return invoke<SetTagTaskResult>('set_tag_task', { tagId, setting })
}

/** The undo of a task setting, or of any change that gave or took boxes. */
export async function undoTagTask(tagId: string | null, receipt: SetTagTaskResult): Promise<void> {
  return invoke<undefined>('undo_tag_task', { tagId, receipt })
}

export async function isBlockTrashed(blockId: string): Promise<boolean> {
  return invoke<boolean>('is_block_trashed', { blockId })
}

export async function getBlockTags(blockId: string): Promise<BlockTag[]> {
  return invoke<BlockTag[]>('get_block_tags', { blockId })
}

export async function addTag(blockId: string, tag: string): Promise<AddedTag> {
  return invoke<AddedTag>('add_tag', { blockId, tag })
}

/** Resolves to the boxes taking the tag off took (T9). */
export async function removeTag(blockId: string, tag: string): Promise<TaskBoxChange[]> {
  return invoke<TaskBoxChange[]>('remove_tag', { blockId, tag })
}

/** Every live tag's colour (docs/plans/tag-colours.md). */
export async function listTagColors(): Promise<TagColor[]> {
  return invoke<TagColor[]>('list_tag_colors')
}

/** The file node a row holding `path` alone stands for, the row left out. */
export async function fileNodeFor(path: string, exceptId: string): Promise<string | null> {
  return invoke<string | null>('file_node_for', { path, exceptId })
}

/** Every file node: a block whose whole text is one file link (docs/plans/clones-pills-links.md). */
export async function listFileNodes(): Promise<FileNode[]> {
  return invoke<FileNode[]>('list_file_nodes')
}

/** Every live clipping's id: what draws a link to one with its mark. */
export async function listClippingIds(): Promise<string[]> {
  return invoke<string[]>('list_clipping_ids')
}

/**
 * The tags of each node among `ids`, in the order it carries them; null for
 * one in the trash or no block: what a link no list's read brought is tinted
 * by (EA6, `lib/link-tags.ts`).
 */
export async function getLinkTags(ids: string[]): Promise<Record<string, readonly string[] | null>> {
  return invoke<Record<string, readonly string[] | null>>('get_link_tags', { ids })
}

/** Every calendar day with its date: what draws a year after a link to a day outside this year. */
export async function listCalendarDays(): Promise<CalendarDay[]> {
  return invoke<CalendarDay[]>('list_calendar_days')
}

export async function setTagColor(tagId: string, color: string): Promise<void> {
  return invoke<undefined>('set_tag_color', { tagId, color })
}

/** The tag a tag's blocks' new children take, or null (Properties & tags). */
export async function getTagChildTag(tagId: string): Promise<NamedTag | null> {
  return invoke<NamedTag | null>('get_tag_child_tag', { tagId })
}

export async function setTagChildTag(tagId: string, childId: string | null): Promise<void> {
  return invoke<undefined>('set_tag_child_tag', { tagId, childId })
}

/** The tag every new clipping takes, or null (Settings › PDFs). */
export async function getClippingsTag(): Promise<ClippingsTag | null> {
  return invoke<ClippingsTag | null>('get_clippings_tag')
}

export async function setClippingsTag(tagId: string | null): Promise<void> {
  return invoke<undefined>('set_clippings_tag', { tagId })
}

/** Gives one of Aleph's own roles to a tag alone, or to none (CLAUDE.md, rule 12): a replace's undo hands it back. */
export async function setOwnTagRole(role: OwnTagRole, tagId: string | null): Promise<void> {
  return invoke<undefined>('set_own_tag_role', { role, tagId })
}

/** An event for the activity log. Nothing comes back. */
export async function recordActivityEvent(report: ActivityReport): Promise<void> {
  return invoke<undefined>('record_activity_event', { report })
}

/** Settings › Storage › Record activity. */
export async function getRecordActivity(): Promise<boolean> {
  return invoke<boolean>('get_record_activity')
}

export async function setRecordActivity(on: boolean): Promise<void> {
  return invoke<undefined>('set_record_activity', { on })
}

/** The last `limit` distinct nodes opened, the latest first: the sidebar's Recent. */
export async function listRecentNodes(limit: number): Promise<BlockWithPlacement[]> {
  return invoke<BlockWithPlacement[]>('list_recent_nodes', { limit })
}

/** The tags a tag extends and the tags below it (T7, docs/plans/t7-tag-inheritance.md). */
export async function getTagExtends(tagId: string): Promise<TagExtends> {
  return invoke<TagExtends>('get_tag_extends', { tagId })
}

export async function setTagExtends(tagId: string, parents: string[]): Promise<SetTagExtendsResult> {
  return invoke<SetTagExtendsResult>('set_tag_extends', { tagId, parents })
}

/** The fields a tag has through the tags it extends, in its page's order. */
export async function getInheritedTagFields(tag: string): Promise<InheritedTagField[]> {
  return invoke<InheritedTagField[]>('get_inherited_tag_fields', { tag })
}

export async function renameTag(oldName: string, newName: string): Promise<void> {
  return invoke<undefined>('rename_tag', { oldName, newName })
}

export async function unbindTypedFieldRow(bound: BoundFieldRow): Promise<void> {
  return invoke<undefined>('unbind_typed_field_row', { bound })
}

export async function deleteTag(tag: string): Promise<DeletedTag> {
  return invoke<DeletedTag>('delete_tag', { tag })
}

/** A tag off several blocks, and back on them, in one call each: a tag's delete redone and undone. */
export async function removeTagFromBlocks(tag: string, blockIds: string[]): Promise<TaskBoxChange[][]> {
  return invoke<TaskBoxChange[][]>('remove_tag_from_blocks', { tag, blockIds })
}

export async function putTagBackOnBlocks(tag: string, items: TagBackItem[]): Promise<void> {
  return invoke<undefined>('put_tag_back_on_blocks', { tag, items })
}

/** The named sections under a block's Properties (inverse relations). */
/** The named sections pointing at a block, each with its first `limit` entries and its total (EA10). */
export async function getInverseRelations(blockId: string, limit: number, withMade = false): Promise<InverseRelation[]> {
  return invoke<InverseRelation[]>('get_inverse_relations', { blockId, limit, ...(withMade ? { withMade } : {}) })
}

/** The Map's pins: every place, or those named (docs/plans/map-section.md, part 2). */
export async function getMapPins(ids?: readonly string[]): Promise<MapPin[]> {
  return invoke<MapPin[]>('map_pins', ids === undefined ? {} : { ids: [...ids] })
}

/** The blocks closest to a page in meaning that nothing ties to it (RB1). */
export async function getRelated(blockId: string): Promise<RelatedBlocks> {
  return invoke<RelatedBlocks>('get_related', { blockId })
}

/** Connect…'s picker: the blocks a question from `from` reaches by what you wrote, for what is typed. */
export async function connectCandidates(from: string, query: string, limit: number): Promise<BlockWithPlacement[]> {
  return invoke<BlockWithPlacement[]>('connect_candidates', { from, query, limit })
}

/** "Connect X to Y": the paths between two blocks (TQ1), without the paths in `dismissed`, each by its stops (TQ3). */
export async function connectTrail(from: string, to: string, dismissed: ReadonlyArray<readonly string[]> = []): Promise<TrailAnswer> {
  return invoke<TrailAnswer>('connect_trail', { from, to, dismissed })
}

/** Keep a path as a trail on today's day (TQ3). */
export async function keepTrail(request: KeepTrailRequest): Promise<KeptTrail> {
  return invoke<KeptTrail>('keep_trail', { request })
}

/** A trail's rows give way to another path (TQ3, Answer again's Keep). */
export async function replaceTrailPath(request: ReplaceTrailPathRequest): Promise<ReplacedTrailPath> {
  return invoke<ReplacedTrailPath>('replace_trail_path', { request })
}

/** A trail's question and its path as its rows read, or null. */
export async function getTrail(id: string): Promise<TrailRecord | null> {
  return invoke<TrailRecord | null>('get_trail', { id })
}

/** The trails asking "connect `from` to `to`", the newest first. */
export async function getKeptTrails(from: string, to: string): Promise<TrailRecord[]> {
  return invoke<TrailRecord[]>('get_kept_trails', { from, to })
}

/** Replace a tag with another, the merge in one write (docs/plans/tag-deletion.md). */
export async function replaceTag(old: string, next: string): Promise<ReplacedTag> {
  return invoke<ReplacedTag>('replace_tag', { old, next })
}

export async function clearTemplateMarks(blockIds: string[]): Promise<ClearedTemplateMark[]> {
  return invoke<ClearedTemplateMark[]>('clear_template_marks', { blockIds })
}

export async function restoreTemplateMarks(marks: ClearedTemplateMark[]): Promise<void> {
  return invoke<undefined>('restore_template_marks', { marks })
}

export async function getTagUsage(tag: string): Promise<TagUsage> {
  return invoke<TagUsage>('get_tag_usage', { tag })
}

export async function getOrCreateTagBlock(tag: string): Promise<string> {
  return invoke<string>('get_or_create_tag_block', { tag })
}

/** Cmd+F's one list: what the text search and the meaning index find, merged and ranked. */
export async function searchAll(query: string, limit: number): Promise<BlockWithPlacement[]> {
  return invoke<BlockWithPlacement[]>('search_all', { query, limit })
}

/** How far the semantic index has got. */
export async function semanticStatus(): Promise<SemanticStatus> {
  return invoke<SemanticStatus>('semantic_status', {})
}

/** The devices that share the workspace (EA13c); null without the document. */
export async function listDevices(): Promise<WorkspaceDevices | null> {
  return invoke<WorkspaceDevices | null>('list_devices', {})
}

export async function searchBlocks(query: string): Promise<BlockWithPlacement[]> {
  return invoke<BlockWithPlacement[]>('search_blocks', { query })
}

export async function recentBlocks(): Promise<BlockWithPlacement[]> {
  return invoke<BlockWithPlacement[]>('recent_blocks', {})
}

export async function findPropertyOwner(blockId: string): Promise<string | null> {
  return invoke<string | null>('find_property_owner', { blockId })
}

/** Windows of lists of entries (a tag's rows, a References section, a named section), each with its length (EA10). */
export async function readEntriesWindows(reads: EntriesWindowRead[]): Promise<Array<ListWindow<ReferenceEntry>>> {
  return invoke<Array<ListWindow<ReferenceEntry>>>('read_entries_windows', { reads })
}

export async function searchTags(query: string): Promise<string[]> {
  return invoke<string[]>('search_tags', { query })
}

export async function getTagsWithProperties(propertyIds: string[]): Promise<string[]> {
  return invoke<string[]>('get_tags_with_properties', { propertyIds })
}

/** The fields a block with `tag` has, its inherited ones with them (T7). */
export async function getTagFieldIds(tag: string): Promise<string[]> {
  return invoke<string[]>('get_tag_field_ids', { tag })
}

export async function getTagSchema(tag: string): Promise<TagSchemaProperty[]> {
  return invoke<TagSchemaProperty[]>('get_tag_schema', { tag })
}

export async function removeSchemaProperty(tag: string, key: string): Promise<TagSchemaProperty[]> {
  return invoke<TagSchemaProperty[]>('remove_schema_property', { tag, key })
}

export async function addTagProperty(tag: string, propertyId: string): Promise<TagSchemaProperty[]> {
  return invoke<TagSchemaProperty[]>('add_tag_property', { tag, propertyId })
}

export async function removeTagProperty(tag: string, propertyId: string): Promise<TagSchemaProperty[]> {
  return invoke<TagSchemaProperty[]>('remove_tag_property', { tag, propertyId })
}

export async function updateTagPropertyRequired(
  tag: string,
  propertyId: string,
  required: boolean,
): Promise<void> {
  return invoke<undefined>('update_tag_property_required', { tag, propertyId, required })
}

export async function reorderTagProperties(
  tag: string,
  orderedPropertyIds: string[],
): Promise<void> {
  return invoke<undefined>('reorder_tag_properties', { tag, orderedPropertyIds })
}

export async function getMissingRequiredProps(
  blockId: string,
  tag: string,
): Promise<MissingRequiredProp[]> {
  return invoke<MissingRequiredProp[]>('get_missing_required_props', { blockId, tag })
}

export const getBlockProperties = (blockId: string) => invoke<BlockProperty[]>('get_block_properties', { blockId })
/** A field given to a node by hand, before its first value (Add field…, docs/plans/ad-hoc-keys.md). */
export const getEmptyField = (blockId: string, propertyId: string) => invoke<BlockProperty | null>('get_empty_field', { blockId, propertyId })

export async function addPropertyValue(
  field: FieldAddress,
  value: string,
  refBlockId: string | null,
  id?: string,
): Promise<PropertyValue> {
  return invoke<PropertyValue>('add_property_value', id === undefined ? { field, value, refBlockId } : { field, value, refBlockId, id })
}

/** A Date value, as its value string, or '' for none (docs/plans/datetime.md). */
export async function setDatePropertyValue(valueId: string, value: string, repeat?: string): Promise<void> {
  return invoke<undefined>('set_date_property_value', repeat === undefined ? { valueId, value } : { valueId, value, repeat })
}

/** Whether a tick can happen on the block, so its Date values offer a repeat (DT4). */
export async function canTick(blockId: string): Promise<boolean> {
  return invoke<boolean>('can_tick', { blockId })
}

export async function rebindPropertyValueRef(
  valueId: string,
  newRefBlockId: string,
  label: string,
  fromTrash = false,
  text: RebindText = {},
): Promise<ReboundValue> {
  return invoke<ReboundValue>('rebind_property_value_ref', { valueId, newRefBlockId, label, fromTrash, text })
}

/**
 * Remove a value. With `trashNode` (the user's removal), the node it named
 * goes to the Trash with it when it lived only in the field and held
 * something; the answer names it.
 */
export async function removePropertyValue(valueId: string, trashNode = false): Promise<RemovedValue> {
  return invoke<RemovedValue>('remove_property_value', { valueId, trashNode })
}

/** The undo of a removal that put the value's node in the Trash: the node back, then the value. */
export async function restoreRemovedValue(field: FieldAddress, value: string, refBlockId: string | null, trashed: string): Promise<PropertyValue> {
  return invoke<PropertyValue>('restore_removed_value', { field, value, refBlockId, trashed })
}

export async function hideBlockField(blockId: string, propertyId: string | null, key: string | null = null): Promise<HiddenBlockField> {
  return invoke<HiddenBlockField>('hide_block_field', { blockId, propertyId, key })
}

export async function unhideBlockField(receipt: HiddenBlockField): Promise<void> {
  return invoke<undefined>('unhide_block_field', { receipt })
}

export async function showBlockField(blockId: string, propertyId: string): Promise<void> {
  return invoke<undefined>('show_block_field', { blockId, propertyId })
}

export async function reorderPropertyValues(propertyId: string, valueIds: string[]): Promise<void> {
  return invoke<undefined>('reorder_property_values', { propertyId, valueIds })
}

export async function getBlockRow(blockId: string): Promise<BlockWithPlacement | null> {
  return invoke<BlockWithPlacement | null>('get_block_row', { blockId })
}

export async function getPropertyValueCounts(propertyId: string): Promise<PropertyValueCount[]> {
  return invoke<PropertyValueCount[]>('get_property_value_counts', { propertyId })
}

export async function getPropertyValueSuggestions(
  propertyDefId: string,
  query: string,
  excludeBlockId: string | null,
): Promise<Block[]> {
  return invoke<Block[]>('get_property_value_suggestions', {
    propertyDefId,
    query,
    excludeBlockId,
  })
}

// Property definition commands
export async function createPropertyDefinition(
  name: string,
  propType: string,
  multi: boolean,
): Promise<PropertyDefinition> {
  return invoke<PropertyDefinition>('create_property_definition', { name, propType, multi })
}

export async function updatePropertyDefinition(
  id: string,
  patch: PropertyDefinitionPatch,
): Promise<PropertyDefinition> {
  return invoke<PropertyDefinition>('update_property_definition', { id, patch })
}

/** A field's heading and part-of switch for one tag; answers what it set before (docs/plans/inverse-by-tag.md). */
export async function setTagFieldSetting(propertyId: string, tag: string, patch: TagFieldSettingPatch): Promise<TagFieldSettingPatch> {
  return invoke<TagFieldSettingPatch>('set_tag_field_setting', { propertyId, tag, patch })
}

/** How many empty fields of the blocks already tagged the field's default would fill. */
export async function countFieldDefaultFill(propertyId: string): Promise<number> {
  return invoke<number>('count_field_default_fill', { propertyId })
}

/** Fill the field's default into them; the ids of the values written. */
export async function fillFieldDefault(propertyId: string): Promise<string[]> {
  return invoke<string[]>('fill_field_default', { propertyId })
}

export async function deletePropertyDefinition(id: string): Promise<void> {
  return invoke<undefined>('delete_property_definition', { id })
}

/**
 * Resolve a row typed inside a tag's `Fields` container into a bound
 * property definition. Returns its id, or null when the row was not one.
 */
export async function bindTypedFieldRow(blockId: string, defId?: string | null): Promise<BoundFieldRow | null> {
  return invoke<BoundFieldRow | null>('bind_typed_field_row', { blockId, defId: defId ?? null })
}

/** "Turn into property" on an ad-hoc key. */
export const promoteAdhocKey = (key: string) => invoke<PromotedAdhocKey>('promote_adhoc_key', { key })
export const getBareKeys = () => invoke<string[]>('get_bare_keys')

export async function unpromoteAdhocKey(receipt: PromotedAdhocKey): Promise<void> {
  return invoke<undefined>('unpromote_adhoc_key', { receipt })
}

/** What a tag's Fields picker lists for `query`. */
export async function searchFieldCandidates(tag: string, query: string): Promise<FieldCandidates> {
  return invoke<FieldCandidates>('search_field_candidates', { tag, query })
}

/** `+ Add field` / `+ Add template content`: an empty row in the container. */
export async function addTagSlotRow(tagBlockId: string, kind: TagContainerKind): Promise<AddedTagSlotRow> {
  return invoke<AddedTagSlotRow>('add_tag_slot_row', { tagBlockId, kind })
}


/** The definition's `Options` container block id, or null while it is freeform. */
export async function getOptionsContainer(defId: string): Promise<string | null> {
  return invoke<string | null>('get_options_container', { defId })
}

export async function getPropertyDefinitions(): Promise<PropertyDefinition[]> {
  return invoke<PropertyDefinition[]>('get_property_definitions')
}

export async function getPropertyDefinition(id: string): Promise<PropertyDefinition> {
  return invoke<PropertyDefinition>('get_property_definition', { id })
}

// Calendar commands
export async function getOrCreateToday(): Promise<CalendarPath> {
  return invoke<CalendarPath>('get_or_create_today')
}

/** The first workspace's tips as Org text, under one row named `title`, for a paste (#72). */
export async function tipsText(title: string): Promise<string> {
  return invoke<string>('tips_text', { title })
}

export async function peekToday(): Promise<CalendarPath | null> {
  return invoke<CalendarPath | null>('peek_today')
}

export async function getOrCreateDate(year: number, month: number, day: number): Promise<CalendarPath> {
  return invoke<CalendarPath>('get_or_create_date', { year, month, day })
}

// A calendar year, month or day. A link to one is a date, which stays a link
// and never dresses as a clone pill.
export async function isCalendarBlock(blockId: string): Promise<boolean> {
  return invoke<boolean>('is_calendar_block', { blockId })
}

// Direct child counts for the day blocks of a given (year, month).
// Returned as `[day, count]` pairs; days without children (or that don't
// yet exist) are absent. Used by the date picker to render a content-
// density dot under each day.
export async function getDayRows(year: number, month: number): Promise<DayRows> {
  return invoke<DayRows>('get_day_rows', { year, month })
}

export async function getBlockAncestors(blockId: string): Promise<string[]> {
  return invoke<string[]>('get_block_ancestors', { blockId })
}

export interface BlockBreadcrumbs {
  ancestors: string[]
  /** The path through the block's one place outside the Library and the pins, when it has exactly one. */
  solePlace?: string[]
  /** Where the path starts in `solePlace`: at the nearest node the Library holds; 0 when absent. */
  solePathFrom?: number
  // Same chain as `ancestors`, but each entry carries the block's content.
  // Surfaces that detect roles by ancestor content (e.g. format a day block
  // as "Friday, 8 May" from its Calendar > year > month chain via
  // `formatBlockLabel`) read this instead of doing N+1 follow-up fetches.
  ancestorEntries: AncestorEntry[]
}

export async function getBlockBreadcrumbs(blockId: string): Promise<BlockBreadcrumbs> {
  return invoke<BlockBreadcrumbs>('get_block_breadcrumbs', { blockId })
}

// Graph commands
/** The kept graph's chunks, as of the change set the answer names (EA14b). */
export async function openGraph(): Promise<GraphOpen> {
  return invoke<GraphOpen>('open_graph')
}

/** The ids and labels of the node slots asked. */
export async function graphNames(slots: readonly number[]): Promise<GraphNames> {
  return invoke<GraphNames>('graph_names', { slots })
}

/** The graph's nodes "Find a node" finds for `query` (EA14c). */
/** The slots of the nodes `ids` name (EA14d, part 3): "Show in graph" finds its node by slot. */
export async function graphSlots(ids: readonly string[]): Promise<GraphSlots> {
  return invoke<GraphSlots>('graph_slots', { ids })
}

export async function findGraphNodes(query: string): Promise<GraphFound> {
  return invoke<GraphFound>('find_graph_nodes', { query })
}

export async function getGraphMembership(ids: readonly string[]): Promise<GraphMembership> {
  return invoke<GraphMembership>('get_graph_membership', { ids })
}

/** Places the Graph found by slot (EA14d, part 3); answers how many were saved. */
export async function saveGraphPlaces(places: GraphPlaces): Promise<number> {
  return invoke<number>('save_graph_places', { places })
}

export async function clearGraphPositions(): Promise<void> {
  return invoke<undefined>('clear_graph_positions')
}

// A block's kind (a search node, code, a formula). `keepLabels`: undo's change, which puts the labels back itself (`restoreLabels`).
export async function setBlockKind(blockId: string, kind: BlockKind | null, opts: { keepLabels?: boolean } = {}): Promise<void> {
  return invoke<undefined>('set_block_kind', { blockId, kind, ...(opts.keepLabels === true ? { labels: 'keep' } : {}) })
}

// A code block's header (C3): its language, then what else Emacs gave it.
export async function setCodeHeader(blockId: string, header: string | null): Promise<void> {
  return invoke<undefined>('set_code_header', { blockId, header })
}

// A passage clipped from a PDF (MD2): a quote block under the host, in page order.
export async function clipPassage(hostId: string, passage: string, place: string, path: string): Promise<BlockWithPlacement> {
  return invoke<BlockWithPlacement>('clip_passage', { hostId, passage, place, path })
}

// The clippings of a PDF, wherever they are, for the viewer's marks (MD2b).
export async function listClippings(path: string, hostId: string | null): Promise<Clipping[]> {
  return invoke<Clipping[]>('list_clippings', { path, hostId })
}

export async function getSearchQuery(blockId: string): Promise<SearchQuery | null> {
  return invoke<SearchQuery | null>('get_search_query', { blockId })
}

export async function setSearchQuery(blockId: string, query: SearchQuery): Promise<void> {
  return invoke<undefined>('set_search_query', { blockId, query })
}

/** The definitions of a block's fields that accept a node as a value (FD1, docs/plans/fields.md). */
export async function fieldsTakingNode(holderId: string, nodeId: string): Promise<string[]> {
  return invoke<string[]>('fields_taking_node', { holderId, nodeId })
}

/** Quick capture's draft, landed at the end of today (docs/plans/capture-draft.md); null for a blank one. */
export async function fileCapture(draft: CaptureDraft): Promise<BlockWithPlacement | null> {
  return invoke<BlockWithPlacement | null>('file_capture', { draft })
}

/** How the list under a block shows (V1, docs/plans/views.md). */
export async function getBlockView(blockId: string): Promise<BlockView | null> {
  return invoke<BlockView | null>('get_block_view', { blockId })
}

export async function setBlockView(blockId: string, view: BlockView | null): Promise<void> {
  return invoke<undefined>('set_block_view', { blockId, view })
}

/** The fields that apply to the rows the list under a block shows. */
export async function viewFieldIds(blockId: string): Promise<string[]> {
  return invoke<string[]>('view_field_ids', { blockId })
}

// --- a node's history (H2, docs/plans/history.md) ---------------------------

export function historyVersions(blockId: string): Promise<NodeVersion[]> {
  return invoke<NodeVersion[]>('history_versions', { blockId })
}

export function historyOpen(commit: string, blockId: string): Promise<OpenedVersion | null> {
  return invoke<OpenedVersion | null>('history_open', { commit, blockId })
}

export function historyTodayBlock(id: string): Promise<Block | null> {
  return invoke<Block | null>('history_today_block', { id })
}

export function historyCut(): Promise<void> {
  return invoke<undefined>('history_cut')
}

export function historyClose(): Promise<void> {
  return invoke<undefined>('history_close')
}

export function historyRestore(scope: string, blockId: string): Promise<RestoreReceipt> {
  return invoke<RestoreReceipt>('history_restore', { scope, blockId })
}

export function historyUndoRestore(receipt: RestoreReceipt): Promise<void> {
  return invoke<undefined>('history_undo_restore', { receipt })
}

export function historyRedoRestore(receipt: RestoreReceipt): Promise<void> {
  return invoke<undefined>('history_redo_restore', { receipt })
}

export async function executeSearchQuery(
  blockId: string,
  query: SearchQuery,
): Promise<BlockWithPlacement[]> {
  return invoke<BlockWithPlacement[]>('execute_search_query', { blockId, query })
}
