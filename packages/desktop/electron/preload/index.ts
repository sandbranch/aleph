// Preload — the ONLY bridge between the renderer and the main process.
//
// The window runs with contextIsolation on, nodeIntegration off and sandbox
// on, so this is the entire surface the renderer can reach. It is deliberately
// thin: one generic invoke plus the app-level calls, with no logic of its own.
// Everything typed lives in `src/lib/ipc.ts` on the renderer side.

import { contextBridge, ipcRenderer } from 'electron'
import type { ChangeSet, TrashedAssets, UnreadFile, UpdateState } from '@aleph/shared'
// The clock alone, by its own entry: the package's whole entry would bring
// its dependencies into a preload that a sandbox lets require none.
import { offsetFromArgv } from '@aleph/shared/clock'

const api = {
  /** The efficiency audit's switch, `ALEPH_AUDIT=1`: the window counts its renders too (`src/lib/audit.ts`). */
  audit: process.env['ALEPH_AUDIT'] === '1',
  /** The e2e harness's `ALEPH_VERIFY_CHANGES=1`: the window checks what it shows after each landing (EA6, `src/lib/shown-check.ts`). */
  verifyChanges: process.env['ALEPH_VERIFY_CHANGES'] === '1',
  /** The app clock's offset in milliseconds, which the main process passes in the window's argv (`--aleph-clock-offset`); 0 with none. */
  clockOffset: offsetFromArgv(process.argv),

  /**
   * Call a data-layer channel. `channel` is validated against the handler
   * registry in the main process; an unknown one rejects rather than
   * silently resolving.
   */
  invoke<T>(channel: string, args?: Record<string, unknown>): Promise<T> {
    return (ipcRenderer.invoke('aleph:invoke', channel, args ?? {}) as Promise<{ value: T }>).then((a) => a.value)
  },
  /**
   * The same call, answered with `upTo`: the last change set sent while it
   * ran, or null (EA6, `main/ipc/graph-changed.ts`).
   */
  invokeAnswer<T>(channel: string, args?: Record<string, unknown>): Promise<{ value: T; upTo: number | null }> {
    return ipcRenderer.invoke('aleph:invoke', channel, args ?? {})
  },
  /** Several calls in one round trip, each answered as `invoke` answers it, with their `upTo`. */
  invokeMany(calls: Array<[string, Record<string, unknown>]>): Promise<{ answers: Array<{ ok: boolean; value?: unknown; error?: string }>; upTo: number | null }> {
    return ipcRenderer.invoke('aleph:invoke_many', calls)
  },
  /** What the window's check found it showed wrongly (EA6). */
  reportChangeMiss: (text: string): Promise<void> => ipcRenderer.invoke('aleph:change_miss', text),

  /**
   * Hear what every write the main process makes changed, whoever made it
   * (EA6, `main/ipc/graph-changed.ts`). Returns the unsubscribe.
   */
  onGraphChanged(callback: (change: ChangeSet) => void): () => void {
    const listener = (_e: unknown, change: ChangeSet) => { callback(change) }
    ipcRenderer.on('aleph:graph-changed', listener)
    return () => ipcRenderer.removeListener('aleph:graph-changed', listener)
  },

  /**
   * Hear the index reloaded from a file changed outside Aleph (LR1,
   * `main/workspace-session.ts`). Returns the unsubscribe.
   */
  onWorkspaceReloaded(callback: (reload: { changed: string[]; headings: number; conflicts: number }) => void): () => void {
    const listener = (_e: unknown, reload: { changed: string[]; headings: number; conflicts: number }) => { callback(reload) }
    ipcRenderer.on('aleph:workspace-reloaded', listener)
    return () => ipcRenderer.removeListener('aleph:workspace-reloaded', listener)
  },

  /**
   * Hear the workspace's status change: an opening workspace's progress, and
   * its landing (EA15b part 8a, `main/workspace-session.ts`). Returns the
   * unsubscribe.
   */
  onWorkspaceStatusChanged(callback: (status: unknown) => void): () => void {
    const listener = (_e: unknown, status: unknown) => { callback(status) }
    ipcRenderer.on('aleph:workspace-status-changed', listener)
    return () => ipcRenderer.removeListener('aleph:workspace-status-changed', listener)
  },

  /**
   * Hear how far a large write of your own has got, and its end (EA15b part
   * 3, `main/services/write-line.ts`). Returns the unsubscribe.
   */
  onLongWrite(callback: (progress: unknown) => void): () => void {
    const listener = (_e: unknown, progress: unknown) => { callback(progress) }
    ipcRenderer.on('aleph:long-write', listener)
    return () => ipcRenderer.removeListener('aleph:long-write', listener)
  },
  /** Cancel the large write `id` (EA15d part 4): true when it takes the cancel and rolls back. */
  cancelLongWrite: (id: number): Promise<boolean> => ipcRenderer.invoke('aleph:long-write-cancel', id),

  /**
   * Hear the files in the folder the load leaves out (EA12a,
   * `main/workspace-session.ts`). Returns the unsubscribe.
   */
  onWorkspaceLeftOut(callback: (files: string[]) => void): () => void {
    const listener = (_e: unknown, files: string[]) => { callback(files) }
    ipcRenderer.on('aleph:workspace-left-out', listener)
    return () => ipcRenderer.removeListener('aleph:workspace-left-out', listener)
  },
  /** The files left out that no window has heard of yet: the open's, before any window started. */
  takeLeftOutFiles: (): Promise<string[]> => ipcRenderer.invoke('aleph:take_left_out_files'),

  /**
   * Hear the files and folders the session couldn't read (#1362,
   * `main/unread-notice.ts`). Returns the unsubscribe.
   */
  onWorkspaceUnread(callback: (files: UnreadFile[]) => void): () => void {
    const listener = (_e: unknown, files: UnreadFile[]) => {
      callback(files)
    }
    ipcRenderer.on('aleph:workspace-unread', listener)
    return () => {
      ipcRenderer.removeListener('aleph:workspace-unread', listener)
    }
  },
  /** The unread files no window has heard of yet: the open's, before any window started. */
  takeUnreadFiles: (): Promise<UnreadFile[]> => ipcRenderer.invoke('aleph:take_unread_files'),

  /** Tabs and windows (W1): the app menu's New Tab and Close Tab, this window's id, closing it. */
  onNewTab(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('aleph:new-tab', listener)
    return () => ipcRenderer.removeListener('aleph:new-tab', listener)
  },
  onCloseTab(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('aleph:close-tab', listener)
    return () => ipcRenderer.removeListener('aleph:close-tab', listener)
  },
  /** An aleph://id/<uuid> link opened outside the app (packages/shared/src/url-scheme.ts): the block to open. */
  onOpenBlock(callback: (blockId: string) => void): () => void {
    const listener = (_e: unknown, blockId: string) => { callback(blockId) }
    ipcRenderer.on('aleph:open-block', listener)
    return () => ipcRenderer.removeListener('aleph:open-block', listener)
  },
  /** The link the app was launched with, or one that came before this window could hear it; once. */
  takeOpenUrl: (): Promise<string | null> => ipcRenderer.invoke('aleph:take_open_url'),
  windowId: (): Promise<number> => ipcRenderer.invoke('aleph:window_id'),
  closeWindow: (): Promise<void> => ipcRenderer.invoke('aleph:close_window'),
  newWindow: (): Promise<void> => ipcRenderer.invoke('aleph:new_window'),

  /**
   * Quick capture (W2): open it from any window; the capture window's own
   * calls, and the main process's word that the next capture begins.
   */
  openCapture: (): Promise<void> => ipcRenderer.invoke('aleph:open_capture'),
  captureReady: (): Promise<boolean> => ipcRenderer.invoke('aleph:capture_ready'),
  captureDraft: (): Promise<unknown> => ipcRenderer.invoke('aleph:capture_draft'),
  saveCaptureDraft: (draft: unknown): Promise<void> => ipcRenderer.invoke('aleph:save_capture_draft', draft),
  captureDone: (): Promise<void> => ipcRenderer.invoke('aleph:capture_done'),
  captureMouse: (through: boolean): Promise<void> => ipcRenderer.invoke('aleph:capture_mouse', through),
  captureKeyStatus: (): Promise<unknown> => ipcRenderer.invoke('aleph:capture_key_status'),
  onCaptureBegin(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('aleph:capture-begin', listener)
    return () => ipcRenderer.removeListener('aleph:capture-begin', listener)
  },
  onCapturePause(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('aleph:capture-pause', listener)
    return () => ipcRenderer.removeListener('aleph:capture-pause', listener)
  },

  /**
   * Hear the app menu's "Settings…" (main/menu.ts), whose Cmd+, accelerator
   * the OS handles before the window sees the key. Returns the unsubscribe.
   */
  onOpenSettings(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('aleph:open-settings', listener)
    return () => ipcRenderer.removeListener('aleph:open-settings', listener)
  },

  /** Hear the File menu's Print and Export entries (main/menu.ts). Returns the unsubscribe. */
  onExportPage(callback: (kind: string) => void): () => void {
    const listener = (_event: unknown, kind: string) => { callback(kind) }
    ipcRenderer.on('aleph:export-page', listener)
    return () => ipcRenderer.removeListener('aleph:export-page', listener)
  },
  /** Export the node as a file the person chooses (docs/plans/document-view.md); the file's path, or null when the dialog was closed. */
  exportDocument: (blockId: string, kind: string): Promise<{ file: string } | null> =>
    ipcRenderer.invoke('aleph:export_document', blockId, kind),
  /** The system's print dialog for the page; true once printed. */
  printPage: (): Promise<boolean> => ipcRenderer.invoke('aleph:print_page'),

  /**
   * A copy or cut of selected rows, as its clipboard flavours
   * (docs/plans/rows-on-the-clipboard.md). Synchronous on purpose, as only
   * the boot read of the settings is besides: a copy event must set its data
   * before it returns, and the subtrees live in the main process. Throws
   * what the main process threw.
   */
  copyRowsSync(request: unknown): unknown {
    const reply = ipcRenderer.sendSync('aleph:copy-rows-sync', request) as
      | { ok: true; value: unknown }
      | { ok: false; error: string }
    if (!reply.ok) throw new Error(reply.error)
    return reply.value
  },

  /**
   * Hear the Edit menu's Select All, whose Cmd+A the OS handles before the
   * window sees the key (main/menu.ts). Returns the unsubscribe.
   */
  onSelectAll(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('aleph:select-all', listener)
    return () => ipcRenderer.removeListener('aleph:select-all', listener)
  },

  /** Hear the Edit menu's Paste as Clones (Shift+Cmd+V). Returns the unsubscribe. */
  onPasteAsClones(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('aleph:paste-as-clones', listener)
    return () => ipcRenderer.removeListener('aleph:paste-as-clones', listener)
  },

  /** Hear the View menu's Writing Mode. Returns the unsubscribe. */
  onWritingMode(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('aleph:writing-mode', listener)
    return () => ipcRenderer.removeListener('aleph:writing-mode', listener)
  },

  /** Tell the main process whether this window is in writing mode, and whether its page takes it: the menu's tick and grey. */
  writingModeState: (on: boolean, takes: boolean): void => { ipcRenderer.send('aleph:writing-mode-state', on, takes) },

  /** Show or hide the window's three buttons (the Mac's): writing mode hides them until the pointer reaches the top edge. */
  windowButtons: (visible: boolean): void => { ipcRenderer.send('aleph:window-buttons', visible) },

  /**
   * Run the window's own paste, as the Edit menu's Paste does: the renderer
   * gets a paste event with the clipboard's flavours. Paste as Clones marks
   * the next paste first, then asks for it.
   */
  triggerPaste: (): Promise<void> => ipcRenderer.invoke('aleph:trigger-paste'),

  getOrgPath: (): Promise<string> => ipcRenderer.invoke('aleph:get_org_path'),
  getWorkspaceStatus: (): Promise<{ path: string | null; dir: string | null; status: string }> =>
    ipcRenderer.invoke('aleph:get_workspace_status'),
  skipBaseWait: (): Promise<void> => ipcRenderer.invoke('aleph:skip_base_wait'),
  openWorkspaceDir: (dir: string): Promise<void> =>
    ipcRenderer.invoke('aleph:open_workspace_dir', dir),
  createWorkspace: (dir: string): Promise<void> =>
    ipcRenderer.invoke('aleph:create_workspace', dir),
  listRecentWorkspaces: (): Promise<unknown[]> => ipcRenderer.invoke('aleph:list_recent_workspaces'),
  forgetRecentWorkspace: (path: string): Promise<void> =>
    ipcRenderer.invoke('aleph:forget_recent_workspace', path),
  revealWorkspace: (path: string): Promise<void> =>
    ipcRenderer.invoke('aleph:reveal_workspace', path),
  revealStartupLog: (): Promise<void> => ipcRenderer.invoke('aleph:reveal_startup_log'),
  openUrl: (url: string): Promise<void> => ipcRenderer.invoke('aleph:open_url', url),
  saveAsset: (name: string, bytes: ArrayBuffer): Promise<{ relPath: string; fileName: string }> =>
    ipcRenderer.invoke('aleph:save_asset', name, bytes),
  pickAttachments: (): Promise<Array<{ relPath: string; fileName: string }>> =>
    ipcRenderer.invoke('aleph:pick_attachments'),
  pickCover: (): Promise<{ relPath: string; fileName: string } | null> => ipcRenderer.invoke('aleph:pick_cover'),
  keepCardThumb: (relPath: string, bytes: ArrayBuffer): Promise<boolean> => ipcRenderer.invoke('aleph:keep_card_thumb', relPath, bytes),
  assetStorageStats: (): Promise<unknown> => ipcRenderer.invoke('aleph:asset_storage_stats'),
  trashUnusedAssets: (names: string[]): Promise<TrashedAssets> => ipcRenderer.invoke('aleph:trash_unused_assets', names),
  revealAssets: (relPaths: string[]): Promise<void> => ipcRenderer.invoke('aleph:reveal_assets', relPaths),
  renameAsset: (
    relPath: string,
    newName: string,
  ): Promise<{ relPath: string; fileName: string; touched: Array<{ id: string; content: string }> }> =>
    ipcRenderer.invoke('aleph:rename_asset', relPath, newName),
  openAsset: (relPath: string): Promise<void> => ipcRenderer.invoke('aleph:open_asset', relPath),
  revealAsset: (relPath: string): Promise<void> => ipcRenderer.invoke('aleph:reveal_asset', relPath),
  pickExistingWorkspace: (): Promise<string | null> =>
    ipcRenderer.invoke('aleph:pick_existing_workspace'),
  pickNewWorkspaceFolder: (): Promise<string | null> =>
    ipcRenderer.invoke('aleph:pick_new_workspace_folder'),

  /**
   * Hand the appearance choice to Electron, so the surfaces it draws natively
   * match the ones the renderer paints. Takes the same three values the UI
   * offers, `system` included — that one returns control to the OS rather
   * than freezing whatever it currently reports.
   */
  setTheme: (preference: string): Promise<void> =>
    ipcRenderer.invoke('aleph:set_theme', preference),
  /**
   * A switch begins (your Inbox of 2026-11-13): every other window takes the
   * theme, and this one learns the scheme to paint, Auto's resolved, and
   * whether a native material sits behind it; the native theme waits for
   * `setTheme`, as the fade starts.
   */
  beginTheme: (preference: string): Promise<{ scheme: 'light' | 'dark'; material: boolean }> =>
    ipcRenderer.invoke('aleph:begin_theme', preference),
  /** The theme set in any window (W1): every window takes it at once. Returns the unsubscribe. */
  onThemeChanged(callback: (preference: string) => void): () => void {
    const listener = (_e: unknown, preference: string) => { callback(preference) }
    ipcRenderer.on('aleph:theme-changed', listener)
    return () => ipcRenderer.removeListener('aleph:theme-changed', listener)
  },

  /**
   * The workspace's own settings, in its folder (docs/plans/workspace-settings.md),
   * as the window boots: synchronous, so the colours and the text apply
   * before its first paint (docs/plans/v2-self-contained-workspace.md). The
   * defaults with no workspace open.
   */
  workspaceSettingsSync(): unknown {
    return ipcRenderer.sendSync('aleph:workspace-settings-sync')
  },
  /** The same, read again from the folder: a window's focus asks for a sync's change. */
  getWorkspaceSettings: (): Promise<unknown> => ipcRenderer.invoke('aleph:get_workspace_settings'),
  setWorkspaceSettings: (patch: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke('aleph:set_workspace_settings', patch),
  /** Renames the open workspace, and its folder with it (#1694). */
  renameWorkspace: (name: string | null): Promise<unknown> => ipcRenderer.invoke('aleph:rename_workspace', name),
  /** A change to them in any window. Returns the unsubscribe. */
  onWorkspaceSettingsChanged(callback: (settings: unknown) => void): () => void {
    const listener = (_e: unknown, settings: unknown) => { callback(settings) }
    ipcRenderer.on('aleph:workspace-settings-changed', listener)
    return () => ipcRenderer.removeListener('aleph:workspace-settings-changed', listener)
  },
  /** Custom shortcuts (K2): the keys the person gave the global actions, this Mac's, by action. */
  getKeymap: (): Promise<Record<string, string | null>> => ipcRenderer.invoke('aleph:get_keymap'),
  setKeymap: (keymap: Record<string, string | null>): Promise<void> => ipcRenderer.invoke('aleph:set_keymap', keymap),
  onKeymapChanged(callback: (keymap: Record<string, string | null>) => void): () => void {
    const listener = (_e: unknown, keymap: Record<string, string | null>) => { callback(keymap) }
    ipcRenderer.on('aleph:keymap-changed', listener)
    return () => ipcRenderer.removeListener('aleph:keymap-changed', listener)
  },

  /** Settings › Places (docs/plans/where-made.md): this Mac's, the window's reading, a place named where you stand. */
  getPlaces: (): Promise<unknown> => ipcRenderer.invoke('aleph:get_places'),
  setPlaces: (patch: unknown): Promise<unknown> => ipcRenderer.invoke('aleph:set_places', patch),
  placeReading: (reading: unknown): Promise<void> => ipcRenderer.invoke('aleph:place_reading', reading),
  namePlaceHere: (name: string, choice?: unknown): Promise<unknown> => ipcRenderer.invoke('aleph:name_place_here', name, choice),
  openLocationSettings: (): Promise<boolean> => ipcRenderer.invoke('aleph:open_location_settings'),
  /** The Map (docs/plans/map-section.md): this Mac's switch for the web's detail, and what it keeps. */
  getMapSettings: (): Promise<unknown> => ipcRenderer.invoke('aleph:get_map_settings'),
  setMapSettings: (patch: unknown): Promise<unknown> => ipcRenderer.invoke('aleph:set_map_settings', patch),
  onMapSettingsChanged(callback: (settings: unknown) => void): () => void {
    const listener = (_e: unknown, settings: unknown) => { callback(settings) }
    ipcRenderer.on('aleph:map-settings-changed', listener)
    return () => ipcRenderer.removeListener('aleph:map-settings-changed', listener)
  },
  mapKept: (): Promise<unknown> => ipcRenderer.invoke('aleph:map_kept'),
  /** Settings › Features: the Graph and the Map, this computer's. */
  getFeatures: (): Promise<unknown> => ipcRenderer.invoke('aleph:get_features'),
  setFeatures: (patch: unknown): Promise<unknown> => ipcRenderer.invoke('aleph:set_features', patch),
  onFeaturesChanged(callback: (features: unknown) => void): () => void {
    const listener = (_e: unknown, features: unknown) => { callback(features) }
    ipcRenderer.on('aleph:features-changed', listener)
    return () => ipcRenderer.removeListener('aleph:features-changed', listener)
  },
  mapOffline: (): Promise<boolean> => ipcRenderer.invoke('aleph:map_offline'),
  onMapOffline(callback: (offline: boolean) => void): () => void {
    const listener = (_e: unknown, offline: boolean) => { callback(offline) }
    ipcRenderer.on('aleph:map-offline', listener)
    return () => ipcRenderer.removeListener('aleph:map-offline', listener)
  },
  searchWorld: (query: string, near: unknown): Promise<unknown> => ipcRenderer.invoke('aleph:search_world', { query, near }),
  addWorldPlace: (pick: unknown): Promise<unknown> => ipcRenderer.invoke('aleph:add_world_place', pick),
  clearMapKept: (): Promise<unknown> => ipcRenderer.invoke('aleph:clear_map_kept'),
  /** Keep page (docs/plans/keep-page.md): the size before you commit, the keep, and its progress. */
  keepPageEstimate: (url: string): Promise<unknown> => ipcRenderer.invoke('aleph:keep_page_estimate', url),
  keepPage: (request: unknown): Promise<unknown> => ipcRenderer.invoke('aleph:keep_page', request),
  keptPagesOf: (url: string): Promise<unknown> => ipcRenderer.invoke('aleph:kept_pages_of', url),
  siteIcon: (site: string): Promise<unknown> => ipcRenderer.invoke('aleph:site_icon', site),
  onKeepPageProgress(callback: (progress: unknown) => void): () => void {
    const listener = (_e: unknown, progress: unknown) => { callback(progress) }
    ipcRenderer.on('aleph:keep-page-progress', listener)
    return () => ipcRenderer.removeListener('aleph:keep-page-progress', listener)
  },
  /** Settings › Connections (docs/plans/mcp-and-api.md): the MCP and the local API, this Mac's. */
  getConnections: (): Promise<unknown> => ipcRenderer.invoke('aleph:get_connections'),
  setConnections: (patch: { mcp?: boolean; api?: boolean }): Promise<unknown> => ipcRenderer.invoke('aleph:set_connections', patch),
  newConnectionToken: (): Promise<unknown> => ipcRenderer.invoke('aleph:new_connection_token'),
  /** Claude Desktop's settings file (docs/plans/claude-desktop-setup.md). */
  setUpClaudeDesktop: (): Promise<unknown> => ipcRenderer.invoke('aleph:set_up_claude_desktop'),
  removeFromClaudeDesktop: (): Promise<unknown> => ipcRenderer.invoke('aleph:remove_from_claude_desktop'),
  showClaudeDesktopFile: (): Promise<unknown> => ipcRenderer.invoke('aleph:show_claude_desktop_file'),
  /** A connection's write, as a step for the window's undo. */
  onConnectionStep(callback: (step: unknown) => void): () => void {
    const listener = (_e: unknown, step: unknown) => { callback(step) }
    ipcRenderer.on('aleph:connection-step', listener)
    return () => ipcRenderer.removeListener('aleph:connection-step', listener)
  },

  /** The update service (docs/plans/test-releases.md): where it stands, this Mac's choice, and the calls. */
  updateState: (): Promise<unknown> => ipcRenderer.invoke('aleph:update_state'),
  checkForUpdates: (): Promise<unknown> => ipcRenderer.invoke('aleph:update_check'),
  downloadUpdate: (): Promise<unknown> => ipcRenderer.invoke('aleph:update_download'),
  installUpdate: (): Promise<unknown> => ipcRenderer.invoke('aleph:update_install'),
  setUpdateAuto: (on: boolean): Promise<unknown> => ipcRenderer.invoke('aleph:update_set_auto', on),
  onUpdateState(callback: (state: UpdateState) => void): () => void {
    const listener = (_e: unknown, state: UpdateState) => { callback(state) }
    ipcRenderer.on('aleph:update-state', listener)
    return () => ipcRenderer.removeListener('aleph:update-state', listener)
  },

  /**
   * The identity service (docs/plans/n1-identity.md, 4.5). Its channels stay
   * outside the registry (D22), so what is typed never reaches a log: each
   * answers a result with a reason, and `identity:changed` carries nothing.
   */
  identityState: (): Promise<unknown> => ipcRenderer.invoke('identity:state'),
  identityUnlock: (passphrase: string): Promise<unknown> => ipcRenderer.invoke('identity:unlock', passphrase),
  identityCreate: (passphrase: string | null): Promise<unknown> => ipcRenderer.invoke('identity:create', passphrase),
  identitySheet: (): Promise<unknown> => ipcRenderer.invoke('identity:sheet'),
  identityChallenge: (): Promise<unknown> => ipcRenderer.invoke('identity:challenge'),
  identityConfirmSheet: (answers: string[]): Promise<unknown> => ipcRenderer.invoke('identity:confirm-sheet', answers),
  identityRecover: (text: string, passphrase: string | null, other: boolean): Promise<unknown> => ipcRenderer.invoke('identity:recover', text, passphrase, other),
  identityAsk: (): Promise<unknown> => ipcRenderer.invoke('identity:ask'),
  identityCancelAsk: (): Promise<unknown> => ipcRenderer.invoke('identity:cancel-ask'),
  identityApprove: (words: string[]): Promise<unknown> => ipcRenderer.invoke('identity:approve', words),
  identityRemove: (device: string): Promise<unknown> => ipcRenderer.invoke('identity:remove', device),
  identityRejoin: (): Promise<unknown> => ipcRenderer.invoke('identity:rejoin'),
  identityForgetKey: (): Promise<unknown> => ipcRenderer.invoke('identity:forget-key'),
  onIdentityChanged(callback: () => void): () => void {
    const listener = () => { callback() }
    ipcRenderer.on('identity:changed', listener)
    return () => ipcRenderer.removeListener('identity:changed', listener)
  },

  /**
   * Web embeds (MD3): a site's answer and whether to ask about a link, kept
   * in the workspace's settings, each answering with them; a link's preview.
   */
  setPreviewSite: (site: string, answer: boolean | null): Promise<unknown> =>
    ipcRenderer.invoke('aleph:set_preview_site', site, answer),
  linkPreview: (url: string): Promise<unknown> => ipcRenderer.invoke('aleph:link_preview', url),
  forgetLinkPreview: (url: string): Promise<unknown> => ipcRenderer.invoke('aleph:forget_link_preview', url),
  // The phone's copy of a card's picture (backlog #1788): made on the window's worker, written by the main process.
  linkPictureWanted: (url: string): Promise<boolean> => ipcRenderer.invoke('aleph:link_picture_wanted', url),
  writeLinkPicture: (url: string, bytes: ArrayBuffer): Promise<boolean> => ipcRenderer.invoke('aleph:write_link_picture', url, bytes),
  setPreviewsOn: (on: boolean): Promise<unknown> => ipcRenderer.invoke('aleph:set_previews_on', on),
}

contextBridge.exposeInMainWorld('aleph', api)

export type AlephBridge = typeof api
