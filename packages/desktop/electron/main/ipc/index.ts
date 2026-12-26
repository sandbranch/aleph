// IPC registration.
//
// One generic `aleph:invoke` channel dispatches through the handler registry,
// plus a handful of app-level channels that do not touch the database.
//
// A handler throw is wrapped so it names the operation and its arguments —
// see `failure.ts`. The service's own text stays at the front of the message,
// so the `NotFound:` / `Database error:` prefixes the Rust produced are
// unchanged.

import { join } from 'node:path'
import { MAKES_ROWS, lookupCentre, lookupPlace, type Places, type PlacesSettings } from '../places.js'
import { addWorldPlace, nameWhereYouStand } from '../services/places.js'
import { searchWorld } from '../map/world-search.js'
import type { AssetCleanupHold, NameChoice, UnreadFile, WorldPlace } from '@aleph/shared'
import { keepGraph } from '../services/graph-kept.js'
import type { ArticleBlock, KeepParts, KeepProgress, KeptPage, KeptPageRef } from '@aleph/shared'
import { ARCHIVES, capturePicture, estimateKeep, foldCopy, readArticle } from '../keep-page.js'
import { keptPagesOf, makeKeptPage } from '../services/keep-page.js'
import { siteIcon } from '../site-icons.js'
import type { Connections } from '../connections.js'
import type { MapPieces } from '../map/map-pieces.js'
import { readMapSettings } from '../preferences.js'
import { IS_MAC, LOCATION_SETTINGS_URL, liveSystemScheme, revealFiles } from '../platform.js'
import { overCapture, refreshCaptureKey } from '../capture-window.js'
import { app, BrowserWindow, dialog, nativeTheme, net, shell, systemPreferences } from 'electron'
import { handleFromApp, onFromApp } from './guard.js'
import { takeOpenUrl } from '../url-scheme.js'
import { DEFAULT_WORKSPACE_SETTINGS,
  isThemePreference,
  readFeatures,
  readKeymap,
  settingsEqual,
  splitKeymap,
  type CopyRowsRequest,
  type DuplicateRowsRequest,
  type OutlineEdit,
  type PasteReceipt,
  type PasteRowsRequest,
  type SetTagTaskResult,
  type SetFieldReceipt,
  type SetFieldRequest,
  type TagBackItem,
  type PreviewSettings,
  type RenamedAsset,
  type WorkspaceSettings, type WorkspaceRenameResult, IMAGE_EXTENSIONS, present } from '@aleph/shared'
import { forgetLinkPreview, linkPreview } from '../link-preview.js'
import { forgetKeptLinkPreview, keepLinkPictureBytes, keepLinkPreview, linkPictureWanted } from '../link-previews-kept.js'
import { asWindow, changeSeq, currentWindow, sendChangeSet } from './graph-changed.js'
import { LONG_ROWS, inLine } from '../services/write-line.js'
import { outlineEditSteps } from '../services/outline-edit.js'
import { deleteRenderingsSteps } from '../services/delete-rendering.js'
import { restoreBlocksSteps, trashBlocksSteps } from '../services/trash.js'
import { addTagToBlocksSteps, deleteTagSteps, putTagBackSteps, removeTagFromBlocksSteps, tagCarrierCount } from '../services/tag-edits.js'
import { setFieldOnBlocksSteps, undoSetFieldOnBlocksSteps } from '../services/selection-fields.js'
import { undoTagTaskSteps } from '../services/tag-tasks.js'
import { duplicateRowsSteps, pasteRowsSteps, pasteSize, receiptRows, redoPasteRowsSteps, undoPasteRowsSteps } from '../services/paste-rows.js'
import type { Ctx, WriteSteps } from '../services/context.js'
import { HANDLERS } from './registry.js'
import { CHANNELS, READ, UPKEEP, isGesture } from '../services/activity-channels.js'
import { ipcFailure, summariseArgs } from './failure.js'
import { auditCall } from '../audit.js'
import { assetArrived } from '../services/asset-arrival.js'
import { assetStorageStats, copyAssetIntoWorkspace, renameAsset, resolveAssetPath, saveAsset, trashUnusedAssets } from '../services/assets.js'
import { CARD_THUMBS_DIR, keepCardThumb } from '../services/card-thumbs.js'
import { isProgram } from '../services/asset-program.js'
import { relinkAsset } from '../services/asset-links.js'
import { copyRows } from '../services/rows-clipboard.js'
import { AppError } from '../services/context.js'
import { exportDocument, isExportKind, printPage } from '../export-files.js'
import type { PreferenceStore } from '../preferences.js'
import { onSettingsTaken, readWorkspaceSettings, updateWorkspaceSettings, workspaceSettings, writeWorkspaceSettings } from '../workspace-settings.js'
import {
  createWorkspace,
  forgetRecentWorkspace,
  listRecentWorkspaces,
  openUrl,
  openWorkspaceDir,
  pickExistingWorkspace,
  pickNewWorkspaceFolder,
  revealStartupLog,
  revealWorkspace,
  type WorkspaceStatus,
} from '../workspace.js'

export interface IpcDeps {
  /** Null until a workspace is open — the setup screen runs without one. */
  getCtx: () => Ctx | null
  appDataDir: string
  /** The data folders of the channels whose workspaces this run never opens (../channel.ts). */
  refusedData: readonly string[]
  getWorkspaceStatus: () => WorkspaceStatus
  /** The person's skip of the opening card's wait for the workspace's base (#1378). */
  skipBaseWait: () => void
  /** Why this computer may not tell which attachments nothing names; null when it may (backlog #1353). */
  assetHold: () => AssetCleanupHold | null
  /** The files the load left out that no window has heard of yet (EA12a). */
  takeLeftOut?: () => string[]
  /** The files the session couldn't read that no window has heard of yet (#1362). */
  takeUnread?: () => UnreadFile[]
  /** The open workspace's folder; null while none is open. */
  getWorkspaceDir: () => string | null
  getOrgPath: () => string
  /** Open another workspace folder in place of the current one. */
  switchWorkspace: (dir: string) => void
  /** Rename the open workspace, and its folder with it (#1694, `workspace-rename.ts`). */
  renameWorkspace: (name: string | null) => WorkspaceRenameResult
  /** This Mac's preferences: Record activity, and the global actions' keys (K2). */
  preferences?: PreferenceStore
  /** File › New Window's, for the palette (W1). */
  newWindow?: () => void
  /** What a window's check found it showed wrongly (EA6, ALEPH_VERIFY_CHANGES). */
  reportWindowMiss?: (text: string) => void
  /** The connections you turn on: the MCP and the local API (docs/plans/mcp-and-api.md). */
  connections?: Connections | null
  /** Where nodes are made, on this Mac (docs/plans/where-made.md). */
  places?: Places | null
  /** The map's pieces, opened at the first ask (docs/plans/map-section.md). */
  mapPieces?: () => MapPieces | null
}

const noWorkspace = () => AppError.invalidInput('No workspace is open')

/** The absolute file a renderer-supplied relPath may touch: inside the
 *  open workspace's assets/, or refused. */
function requireAsset(deps: IpcDeps, relPath: string): string {
  const dir = deps.getWorkspaceDir()
  if (dir === null) throw noWorkspace()
  const file = resolveAssetPath(dir, relPath)
  if (file === null) throw AppError.invalidInput(`Not an attachment path: ${relPath}`)
  return file
}

/**
 * The context a call answers from. A call made while a node's history is in
 * view carries its scope (H2, docs/plans/history.md): a read answers from
 * that version's scratch index, Aleph's upkeep runs there too, and a write
 * is refused. History's own calls always answer from the live workspace.
 */
function scoped(
  ctx: Ctx,
  channel: string,
  args: Record<string, unknown>,
  reads = CHANNELS[channel] === READ || CHANNELS[channel] === UPKEEP,
): { ctx: Ctx; args: Record<string, unknown> } {
  const scope = args['atVersion']
  if (typeof scope !== 'string') return { ctx, args }
  const { atVersion: _scope, ...rest } = args
  if (channel.startsWith('history_')) return { ctx, args: rest }
  if (!reads) throw AppError.invalidInput(`A past version is read-only: ${channel}`)
  if (ctx.versions === undefined) throw AppError.invalidInput('No history in this session')
  return { ctx: ctx.versions.ctx(scope), args: rest }
}

export function registerIpc(deps: IpcDeps): void {
  /** The open workspace's folder; null on a setup screen, with none open. */
  const openDir = (): string | null => {
    const status = deps.getWorkspaceStatus()
    return status.status === 'ready' ? status.dir : null
  }
  /** Every window keeps the workspace's settings, quick capture's included: all of them take a change. */
  const tellWindows = (settings: WorkspaceSettings): void => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('aleph:workspace-settings-changed', settings)
  }
  // Settings another device changed reach every window as they land (EA13c).
  onSettingsTaken(dir => {
    if (dir === openDir()) tellWindows(readWorkspaceSettings(dir))
  })
  /** The open workspace's previews (MD3), as the main process keeps them: a link's check asks no disk. */
  const previews = (): PreviewSettings | null => {
    const dir = openDir()
    return dir === null ? null : workspaceSettings(dir).previews
  }

  // An answer carries `upTo`, the last change set sent while its call ran,
  // or null when none was: the window lands its edit with every change set
  // up to it (EA6, ./graph-changed.ts).
  const upTo = (before: number): number | null => (changeSeq() > before ? changeSeq() : null)

  // A call's turn (EA15b part 3, `../services/write-line.ts`): while a large
  // write of your own runs in slices, every call waits in the open
  // workspace's line and runs after it, in the order made, so no answer
  // holds half a write. With no workspace open a call runs at once.
  // The channels below that read or write the open workspace's index outside
  // `aleph:invoke` (its settings, an attachment's links, a kept page, a place,
  // the graph kept or let go) take the same turn; what one writes after an
  // `await` takes a turn of its own then (`inLine`).
  const inTurn = <T,>(go: () => T): T | Promise<Awaited<T>> => {
    const line = deps.getCtx()?.line
    return line === undefined ? go() : line.turn(go)
  }

  /**
   * The channels whose size a selection or a tag's use sets: each one's
   * steps when it is large, `LONG_ROWS` rows or more, counted from its
   * arguments before it runs, and null when it runs in one go.
   */
  const LONG: Record<string, (ctx: Ctx, args: Record<string, unknown>) => WriteSteps<unknown> | null> = {
    apply_outline_edit: (c, x) => {
      const edit = x['edit'] as OutlineEdit
      return edit.ops.length >= LONG_ROWS ? outlineEditSteps(c, edit) : null
    },
    // A selection's Delete, its redo and its undo.
    delete_renderings: (c, x) => {
      const ids = x['placementIds'] as string[]
      return ids.length >= LONG_ROWS ? deleteRenderingsSteps(c, ids) : null
    },
    trash_blocks: (c, x) => {
      const ids = x['blockIds'] as string[]
      return ids.length >= LONG_ROWS ? trashBlocksSteps(c, ids) : null
    },
    restore_blocks: (c, x) => {
      const ids = x['blockIds'] as string[]
      return ids.length >= LONG_ROWS ? restoreBlocksSteps(c, ids) : null
    },
    // A tag deleted from the rows that carry it, and the boxes its undo gives back.
    delete_tag: (c, x) => {
      const tag = x['tag'] as string
      return tagCarrierCount(c, tag) >= LONG_ROWS ? deleteTagSteps(c, tag) : null
    },
    undo_tag_task: (c, x) => {
      const receipt = x['receipt'] as SetTagTaskResult
      return receipt.boxes.length + receipt.fields.length >= LONG_ROWS ? undoTagTaskSteps(c, x['tagId'] as string | null, receipt) : null
    },
    // A tag's delete redone and undone, a call each.
    remove_tag_from_blocks: (c, x) => {
      const ids = x['blockIds'] as string[]
      return ids.length >= LONG_ROWS ? removeTagFromBlocksSteps(c, x['tag'] as string, ids) : null
    },
    // Add tag and a field set on the rows' toolbar (#112), and the field's undo.
    add_tag_to_blocks: (c, x) => {
      const ids = x['blockIds'] as string[]
      return ids.length >= LONG_ROWS ? addTagToBlocksSteps(c, x['tag'] as string, ids) : null
    },
    set_field_on_blocks: (c, x) => {
      const request = x['request'] as SetFieldRequest
      return request.blockIds.length >= LONG_ROWS ? setFieldOnBlocksSteps(c, request) : null
    },
    undo_set_field_on_blocks: (c, x) => {
      const receipt = x['receipt'] as SetFieldReceipt
      return receipt.rows.length >= LONG_ROWS ? undoSetFieldOnBlocksSteps(c, receipt) : null
    },
    put_tag_back_on_blocks: (c, x) => {
      const items = x['items'] as TagBackItem[]
      return items.length >= LONG_ROWS ? putTagBackSteps(c, x['tag'] as string, items) : null
    },
    // A paste of rows, its undo and its redo, and Duplicate.
    paste_rows: (c, x) => {
      const request = x['request'] as PasteRowsRequest
      return pasteSize(request) >= LONG_ROWS ? pasteRowsSteps(c, request) : null
    },
    undo_paste_rows: (c, x) => {
      const receipt = x['receipt'] as PasteReceipt
      return receiptRows(receipt) >= LONG_ROWS ? undoPasteRowsSteps(c, receipt) : null
    },
    redo_paste_rows: (c, x) => {
      const receipt = x['receipt'] as PasteReceipt
      return receiptRows(receipt) >= LONG_ROWS ? redoPasteRowsSteps(c, receipt) : null
    },
    duplicate_rows: (c, x) => {
      const request = x['request'] as DuplicateRowsRequest
      return request.rows.length >= LONG_ROWS ? duplicateRowsSteps(c, request) : null
    },
  }

  // A large write of your own cancelled (EA15d part 4,
  // docs/plans/ea15d-waiting-screens.md, §4.2): outside the line, which the
  // write holds, so the cancel reaches it between two of its slices. True
  // when the write takes it.
  handleFromApp('aleph:long-write-cancel', (_e, id: unknown): boolean => {
    if (typeof id !== 'number') return false
    return deps.getCtx()?.line?.cancel(id) ?? false
  })

  handleFromApp('aleph:invoke', (event, channel: string, given: Record<string, unknown> | undefined) =>
    inTurn(() => {
      const before = changeSeq()
      // Its writes name its window (W1): the others land them once they pause.
      const out = asWindow(event.sender.id, () => invokeChannel(channel, given), isGesture(channel, given ?? {}))
      return out instanceof Promise
        ? out.then((value: unknown) => ({ value, upTo: upTo(before) }))
        : { value: out, upTo: upTo(before) }
    }),
  )

  // Several calls in one round trip (2026-10-16): what a page asks in one
  // tick, each row's reads as it mounts, crosses once. Each call runs as
  // `aleph:invoke` runs it, in order and under its window; the answers come
  // back together, each failure its call's own.
  handleFromApp('aleph:invoke_many', async (event, calls: Array<[string, Record<string, unknown> | undefined]>) => {
    const before = changeSeq()
    const started = calls.map(([channel, given]) => {
      try {
        return Promise.resolve(inTurn(() => asWindow(event.sender.id, () => invokeChannel(channel, given), isGesture(channel, given ?? {}))))
      } catch (err) {
        // why: the throw is kept as a rejection, settled with the other calls below.
        return Promise.reject(err)
      }
    })
    const settled = await Promise.allSettled(started)
    const answers = settled.map((s) =>
      s.status === 'fulfilled'
        ? { ok: true, value: s.value }
        : { ok: false, error: s.reason instanceof Error ? s.reason.message : String(s.reason) },
    )
    return { answers, upTo: upTo(before) }
  })

  // What a call's writes changed goes to every window as one change set once
  // the call is done (EA6, ./graph-changed.ts), a call that throws included:
  // what it wrote before it threw stays written.
  const invokeChannel = (channel: string, given: Record<string, unknown> | undefined): unknown =>
    auditCall(channel, given, () => {
      let out: unknown
      try {
        out = runChannel(channel, given)
      } finally {
        if (!(out instanceof Promise)) sendChangeSet()
      }
      return out instanceof Promise ? out.finally(sendChangeSet) : out
    })

  const runChannel = (channel: string, given: Record<string, unknown> | undefined): unknown => {
    const handler = HANDLERS[channel]
    if (handler === undefined) throw new Error(`Unknown channel: ${channel}`)

    const live = deps.getCtx()
    if (live === null) {
      throw new Error(`No workspace is open; cannot handle ${channel}`)
    }
    const { ctx, args } = scoped(live, channel, given ?? {})
    try {
      // A write is logged for the activity log once it returns; a read, or a
      // call that fails, is not.
      const logged = ctx.activity?.beforeCall(ctx.db, channel, args) ?? null
      // Rows a gesture makes are stamped with where they were made (docs/plans/where-made.md).
      const places = deps.places !== undefined && deps.places !== null && MAKES_ROWS.has(channel) ? deps.places : null
      const since = places?.before(ctx) ?? 0
      // A large write of your own runs in slices, on the live workspace
      // alone: a past version's index takes no write, and has no line.
      const steps = ctx === live && ctx.line !== undefined ? (LONG[channel]?.(ctx, args) ?? null) : null
      const caller = currentWindow()
      const raw =
        steps === null
          ? handler(ctx, args)
          : present(ctx.line).long(ctx.db, steps, fn => (caller === null ? fn() : asWindow(caller, fn)))
      const out = places === null ? raw : raw instanceof Promise ? raw.then((v: unknown) => (void places.after(ctx, since), v)) : (void places.after(ctx, since), raw)
      // An async handler fails later, past this try: its failure gets the
      // same wrapping and logging.
      if (out instanceof Promise) {
        return out.then(
          (value: unknown) => {
            logged?.(value)
            return value
          },
          (err: unknown) => {
            console.error(`[ipc] ${channel}(${summariseArgs(args)}) failed:`, err)
            throw ipcFailure(channel, args, err)
          },
        )
      }
      logged?.(out)
      return out
    } catch (err) {
      // Logged here as well as thrown: the renderer may swallow a rejection
      // (several call sites are fire-and-forget `.then()` chains with no
      // catch), and a write that silently fails is the worst case this
      // exists to prevent.
      console.error(`[ipc] ${channel}(${summariseArgs(args)}) failed:`, err)
      throw ipcFailure(channel, args, err)
    }
  }

  // Windows (W1, docs/plans/tabs-and-windows.md): a window's own id, which
  // the graph-changed message names; and closing it, when its last tab goes.
  handleFromApp('aleph:window_id', event => event.sender.id)
  handleFromApp('aleph:close_window', event => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  handleFromApp('aleph:new_window', () => deps.newWindow?.())
  // The window's check of what it shows (EA6): a miss goes beside the change
  // sets' own, for the e2e harness.
  handleFromApp('aleph:change_miss', (_e, text: string) => {
    if (typeof text === 'string') deps.reportWindowMiss?.(text)
  })
  // The aleph:// link the app was launched with, or one that came before a
  // window could hear it (../url-scheme.ts); the window asks once on mount.
  handleFromApp('aleph:take_open_url', () => takeOpenUrl())

  // A copy of rows (docs/plans/rows-on-the-clipboard.md): synchronous, as
  // only the boot read of the settings is besides, since the copy event sets
  // its data before it returns. A failure travels back as a value; a throw
  // here would leave the renderer waiting.
  onFromApp('aleph:copy-rows-sync', (event, request: CopyRowsRequest & { atVersion?: string }) => {
    const live = deps.getCtx()
    try {
      if (live === null) throw new Error('No workspace is open; cannot copy rows')
      // Rows copied from a past version are its rows (H2).
      const { ctx, args } = scoped(live, 'copy_rows', request as unknown as Record<string, unknown>, true)
      event.returnValue = { ok: true, value: copyRows(ctx, args as unknown as CopyRowsRequest) }
    } catch (err) {
      console.error('[ipc] copy-rows-sync failed:', err)
      event.returnValue = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  // The window's own paste, as the Edit menu's Paste runs it: Paste as
  // Clones marks the next paste, then asks for it.
  handleFromApp('aleph:trigger-paste', event => { event.sender.paste() })

  handleFromApp('aleph:get_org_path', () => deps.getOrgPath())
  handleFromApp('aleph:get_workspace_status', () => deps.getWorkspaceStatus())
  handleFromApp('aleph:skip_base_wait', () => {
    deps.skipBaseWait()
  })
  handleFromApp('aleph:take_left_out_files', () => deps.takeLeftOut?.() ?? [])
  handleFromApp('aleph:take_unread_files', () => deps.takeUnread?.() ?? [])
  // A folder with no settings yet starts from the open workspace's (V2).
  handleFromApp('aleph:open_workspace_dir', (_e, dir: string) =>
    { openWorkspaceDir(deps.appDataDir, dir, deps.switchWorkspace, openDir(), deps.refusedData) },
  )
  handleFromApp('aleph:create_workspace', (_e, dir: string) =>
    { createWorkspace(deps.appDataDir, dir, deps.switchWorkspace, openDir()) },
  )
  handleFromApp('aleph:list_recent_workspaces', () => listRecentWorkspaces(deps.appDataDir))
  // The workspace's own settings, in its folder (docs/plans/workspace-settings.md,
  // docs/plans/v2-self-contained-workspace.md). A window reads them as it
  // boots, synchronously, so the colours and the text apply before its first
  // paint; the second synchronous channel, beside the copy of rows. A throw
  // would leave the window waiting, so a failure is the defaults. The setup
  // screens, with no workspace open, paint the defaults.
  onFromApp('aleph:workspace-settings-sync', event => {
    try {
      const dir = openDir()
      event.returnValue = dir === null ? DEFAULT_WORKSPACE_SETTINGS : readWorkspaceSettings(dir)
    } catch (err) {
      console.error('[ipc] workspace-settings-sync failed:', err)
      event.returnValue = DEFAULT_WORKSPACE_SETTINGS
    }
  })
  // Read again as a window takes focus: a change a sync brought reaches
  // every window.
  handleFromApp('aleph:get_workspace_settings', () => {
    const dir = openDir()
    if (dir === null) return DEFAULT_WORKSPACE_SETTINGS
    const before = workspaceSettings(dir)
    const now = readWorkspaceSettings(dir)
    if (!settingsEqual(before, now)) tellWindows(now)
    return now
  })
  handleFromApp('aleph:set_workspace_settings', (_e, patch: Partial<WorkspaceSettings> | null) =>
    inTurn(() => {
      const dir = openDir()
      if (dir === null || patch === null || typeof patch !== 'object') return DEFAULT_WORKSPACE_SETTINGS
      // The home zone is the open's (docs/plans/home-time-zone.md): a window
      // never changes it, since the files' times would read in another zone.
      const { timeZone: _zone, ...sections } = patch
      const next = writeWorkspaceSettings(dir, sections)
      tellWindows(next)
      return next
    }),
  )
  // Renaming the workspace renames its folder (#1694): in the session's line, after a large write ends.
  handleFromApp('aleph:rename_workspace', (_e, name: string | null) =>
    inTurn(() => {
      const result = deps.renameWorkspace(typeof name === 'string' ? name : null)
      const dir = openDir()
      if (dir !== null) tellWindows(readWorkspaceSettings(dir))
      return result
    }),
  )
  handleFromApp('aleph:forget_recent_workspace', (_e, path: string) =>
    { forgetRecentWorkspace(deps.appDataDir, path) },
  )
  handleFromApp('aleph:reveal_workspace', (_e, path: string) =>
    { revealWorkspace(deps.appDataDir, path) },
  )
  handleFromApp('aleph:reveal_startup_log', () => {
    revealStartupLog(deps.appDataDir)
  })
  handleFromApp('aleph:open_url', (_e, url: string) => openUrl(url))
  // Attachments (A1, docs/plans/attachments.md): the bytes land in the
  // workspace folder's assets/, and the link the caller inserts is an
  // ordinary text edit, so this writes no SQLite and asks for no sync.
  handleFromApp('aleph:save_asset', (_e, name: string, bytes: ArrayBuffer) => {
    const dir = deps.getWorkspaceDir()
    if (dir === null) throw noWorkspace()
    return saveAsset(dir, name, new Uint8Array(bytes))
  })
  // A card's picture, small (docs/plans/page-icons-and-covers.md, part 4b):
  // the window's copy, kept in the app's cache, never the folder.
  handleFromApp('aleph:keep_card_thumb', async (_e, relPath: string, bytes: ArrayBuffer) => {
    const dir = deps.getWorkspaceDir()
    // Anything but a WebP's bytes reads as none, and is refused.
    if (dir === null || typeof relPath !== 'string') return false
    return keepCardThumb(join(deps.appDataDir, CARD_THUMBS_DIR), dir, relPath, new Uint8Array(bytes))
  })
  // A2 (docs/plans/attachments.md): the row menu's "Attach file…" picks
  // files and copies each into assets/; open and reveal act on a link's
  // relPath, resolved through the same gate as the aleph-asset: protocol.
  handleFromApp('aleph:pick_attachments', async (e) => {
    const dir = deps.getWorkspaceDir()
    if (dir === null) throw noWorkspace()
    // From quick capture's window, which would go at the dialog's focus.
    const result = await overCapture(e.sender, () => dialog.showOpenDialog({
      title: 'Attach files',
      buttonLabel: 'Attach',
      properties: ['openFile', 'multiSelections'],
    }))
    if (result.canceled) return []
    return result.filePaths.map(p => copyAssetIntoWorkspace(dir, p))
  })
  // A page's cover (docs/plans/page-icons-and-covers.md): one picture,
  // copied into assets/ as an attachment is; the renderer sets it.
  handleFromApp('aleph:pick_cover', async (e) => {
    const dir = deps.getWorkspaceDir()
    if (dir === null) throw noWorkspace()
    const result = await overCapture(e.sender, () => dialog.showOpenDialog({
      title: 'Choose a cover',
      buttonLabel: 'Choose',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: [...IMAGE_EXTENSIONS] }],
    }))
    const path = result.filePaths[0]
    if (result.canceled || path === undefined) return null
    return copyAssetIntoWorkspace(dir, path)
  })
  // The Storage section (A3): what assets/ holds, and the one deleter —
  // unused files recomputed at action time and moved to the OS trash.
  handleFromApp('aleph:asset_storage_stats', () =>
    inTurn(() => {
      const dir = deps.getWorkspaceDir()
      const ctx = deps.getCtx()
      if (dir === null || ctx === null) return { files: 0, bytes: 0, unused: [], held: null }
      return assetStorageStats(dir, ctx.db, deps.assetHold())
    }),
  )
  handleFromApp('aleph:trash_unused_assets', (_e, names: string[]) =>
    inTurn(async () => {
      const dir = deps.getWorkspaceDir()
      const ctx = deps.getCtx()
      if (dir === null || ctx === null) throw noWorkspace()
      return trashUnusedAssets(dir, ctx.db, (file) => shell.trashItem(file), names, deps.assetHold())
    }),
  )
  handleFromApp('aleph:rename_asset', (_e, relPath: string, newName: string) =>
    inTurn((): RenamedAsset => {
      const dir = deps.getWorkspaceDir()
      if (dir === null) throw noWorkspace()
      const renamed = renameAsset(dir, relPath, newName)
      // Every link to the file follows it, and its widths (./services/asset-links.ts).
      const ctx = deps.getCtx()
      const touched = ctx !== null ? relinkAsset(ctx, relPath, renamed.relPath) : []
      return { ...renamed, touched }
    }),
  )
  handleFromApp('aleph:open_asset', async (_e, relPath: string) => {
    // One iCloud keeps online only opens once it lands (../services/asset-arrival.ts).
    await assetArrived(requireAsset(deps, relPath))
    const file = requireAsset(deps, relPath)
    // A program is shown, never opened: opening would run it (S3).
    if (isProgram(file)) {
      shell.showItemInFolder(file)
      return ''
    }
    return shell.openPath(file)
  })
  handleFromApp('aleph:reveal_asset', (_e, relPath: string) => {
    shell.showItemInFolder(requireAsset(deps, relPath))
  })
  // Clean up's files the system kept Aleph from moving, selected together
  // in the file manager, which can move them. Until R1 (docs/roadmap.md, R1).
  handleFromApp('aleph:reveal_assets', (_e, relPaths: string[]) => {
    revealFiles(relPaths.map((relPath) => requireAsset(deps, relPath)), (file) => { shell.showItemInFolder(file) })
  })
  handleFromApp('aleph:pick_existing_workspace', () => pickExistingWorkspace())
  handleFromApp('aleph:pick_new_workspace_folder', () => pickNewWorkspaceFolder())
  // Print, PDF, Markdown and Word (docs/plans/document-view.md, parts 3 and 4).
  handleFromApp('aleph:export_document', (event, blockId: string, kind: unknown) => {
    const ctx = deps.getCtx()
    if (ctx === null) throw noWorkspace()
    if (!isExportKind(kind)) throw AppError.invalidInput('Export as PDF, Markdown or Word')
    return exportDocument(event.sender, ctx, blockId, kind)
  })
  handleFromApp('aleph:print_page', (event) => printPage(event.sender))

  // Appearance. The renderer paints itself from a `data-theme` attribute, but
  // the surfaces Chromium and the system draw natively (the sidebar's
  // material, scrollbars, the popup a native <select> opens) follow
  // `nativeTheme` alone. Without it, choosing Dark on a light desktop leaves
  // a white material down the side of a dark app.
  //
  // A switch is two calls (your Inbox of 2026-11-13: the whole window in
  // one fade, every part at once). `begin_theme` before a window's fade:
  // every other window takes the theme as its own switch would (W1, your
  // answer of 2026-10-09), and the window learns which scheme to paint,
  // Auto's included, and whether a native material sits behind it, to cover
  // it. Then `set_theme` as the fade starts: the traffic lights and the
  // material change there, the lights with the rest of the window and the
  // material beneath its cover (useTheme), since nothing can fade what the
  // system draws.
  // The OS's own scheme, kept while the app follows it: once a theme is
  // chosen, `shouldUseDarkColors` reads the choice.
  let systemDark = nativeTheme.shouldUseDarkColors
  nativeTheme.on('updated', () => {
    if (nativeTheme.themeSource === 'system') systemDark = nativeTheme.shouldUseDarkColors
  })
  const systemScheme = (): 'light' | 'dark' => {
    if (nativeTheme.themeSource === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    // macOS says it live, whatever the app chose.
    return liveSystemScheme(() => systemPreferences.getUserDefault('AppleInterfaceStyle', 'string')) ?? (systemDark ? 'dark' : 'light')
  }
  let announced: string = nativeTheme.themeSource
  handleFromApp('aleph:begin_theme', (event, preference: string) => {
    if (!isThemePreference(preference)) throw new Error(`Unknown theme: ${preference}`)
    if (announced !== preference) {
      announced = preference
      // The preload listens on the same name.
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.webContents !== event.sender) win.webContents.send('aleph:theme-changed', preference)
      }
    }
    // The Mac's window alone draws a native material behind the page (WINDOW_MATERIAL), which the renderer paints around.
    return { scheme: preference === 'system' ? systemScheme() : preference, material: IS_MAC }
  })
  handleFromApp('aleph:set_theme', (_e, preference: string) => {
    if (!isThemePreference(preference)) throw new Error(`Unknown theme: ${preference}`)
    announced = preference
    if (nativeTheme.themeSource === preference) return
    nativeTheme.themeSource = preference
    // macOS lays the title bar out again for the new appearance, which puts
    // the traffic lights at its default place, the window's top, until
    // Electron puts them back at `trafficLightPosition` on a later task: a
    // frame between showed them there about one switch in four (your
    // recordings of 2026-11-13). Put back at once, and over the next frames.
    const placeLights = () => {
      for (const win of BrowserWindow.getAllWindows()) {
        const at = win.isDestroyed() ? null : win.getWindowButtonPosition()
        if (at !== null) win.setWindowButtonPosition(at)
      }
    }
    if (IS_MAC) {
      placeLights()
      setImmediate(placeLights)
      for (const ms of [8, 16, 33]) setTimeout(placeLights, ms)
    }
  })

  // Custom shortcuts (K2, docs/plans/custom-shortcuts.md): here, the global
  // actions' keys, this Mac's, in app data; the rest of the keymap is the
  // workspace's, in its settings (V2).
  handleFromApp('aleph:get_keymap', () => deps.preferences?.get().keymap ?? {})
  // Keep page (docs/plans/keep-page.md): the size before you commit, then
  // each part read from the web, its progress told to the asking window,
  // and the kept page made through the services in one transaction.
  handleFromApp('aleph:keep_page_estimate', (_e, url: string) => estimateKeep(url))
  // The kept pages of a link's address, the newest first: its toolbar's Open page.
  handleFromApp('aleph:kept_pages_of', (_e, url: string) =>
    inTurn((): KeptPageRef[] => {
      const ctx = deps.getCtx()
      return ctx === null ? [] : keptPagesOf(ctx, url)
    }),
  )
  handleFromApp('aleph:keep_page', async (event, request: { url: string; title: string; parts: KeepParts }): Promise<KeptPage> => {
    const ctx = deps.getCtx()
    const dir = deps.getWorkspaceDir()
    if (ctx === null || dir === null) throw noWorkspace()
    const { url, parts } = request
    const tell = (p: Omit<KeepProgress, 'url'>) => { event.sender.send('aleph:keep-page-progress', { url, ...p }) }
    const failed: Array<keyof KeepParts> = []
    const fail = (part: keyof KeepParts, err: unknown) => {
      failed.push(part)
      tell({ part, state: 'failed', detail: err instanceof Error ? err.message : String(err) })
    }
    let title = request.title
    let blocks: ArticleBlock[] | null = null
    let copy: string | null = null
    let picture: string | null = null
    const archived: string[] = []
    const named = (suffix: string) => `${request.title.replace(/[^\p{L}\p{N} -]+/gu, '').trim().slice(0, 60) || 'page'}${suffix}`
    // The parts side by side, each telling the window as it starts, lands or
    // fails (your Inbox of 2026-11-17: one after another left long stretches
    // with nothing moving); the page is made once they've all answered.
    const jobs: Array<Promise<void>> = []
    if (parts.article) {
      jobs.push((async () => {
        tell({ part: 'article', state: 'working' })
        try {
          const article = await readArticle(url)
          title = article.title || title
          blocks = article.blocks
          tell({ part: 'article', state: 'done', detail: `${article.blocks.length} rows` })
        } catch (err) {
          // why: `fail` tells the window which part failed and why; the other parts go on.
          fail('article', err)
        }
      })())
    }
    if (parts.copy) {
      jobs.push((async () => {
        tell({ part: 'copy', state: 'working' })
        try {
          const html = Buffer.from(await foldCopy(url), 'utf8')
          copy = saveAsset(dir, named('.html'), html).relPath
          tell({ part: 'copy', state: 'done', detail: `${(html.length / 1_000_000).toFixed(1)} MB` })
        } catch (err) {
          // why: `fail` tells the window which part failed and why; the other parts go on.
          fail('copy', err)
        }
      })())
    }
    if (parts.picture) {
      jobs.push((async () => {
        tell({ part: 'picture', state: 'working' })
        try {
          const webp = await capturePicture(url)
          picture = saveAsset(dir, named(' (picture).webp'), webp).relPath
          tell({ part: 'picture', state: 'done', detail: `${(webp.length / 1_000_000).toFixed(1)} MB` })
        } catch (err) {
          // why: `fail` tells the window which part failed and why; the other parts go on.
          fail('picture', err)
        }
      })())
    }
    if (parts.archive) {
      jobs.push((async () => {
        tell({ part: 'archive', state: 'working' })
        for (const archive of ARCHIVES) {
          try {
            const at = await archive.save(url)
            archived.push(at)
            tell({ part: 'archive', state: 'done', detail: at })
          } catch (err) {
            // why: `fail` tells the window which part failed and why; the other parts go on.
            fail('archive', err)
          }
        }
      })())
    }
    await Promise.all(jobs)
    if (blocks === null && copy === null && picture === null && archived.length === 0) return { pageId: null, title, failed }
    // Made once its parts answered: at its turn, behind a large write that started meanwhile (EA15b part 3).
    const made = await inLine(ctx, () => makeKeptPage(ctx, { url, title, blocks, copy, picture, archived }))
    return { ...made, failed }
  })
  // Settings › Places (docs/plans/where-made.md): this Mac's, and the window's reading.
  handleFromApp('aleph:get_places', () => deps.places?.settings() ?? null)
  handleFromApp('aleph:set_places', (_e, patch: Partial<PlacesSettings>) => deps.places?.set(patch) ?? null)
  handleFromApp('aleph:place_reading', (_e, reading: { lat: number; lon: number; accuracy: number }) => deps.places?.setReading(reading))
  handleFromApp('aleph:open_location_settings', async () => {
    if (LOCATION_SETTINGS_URL === null) return false
    await shell.openExternal(LOCATION_SETTINGS_URL)
    return true
  })
  handleFromApp('aleph:name_place_here', (_e, name: string, choice?: NameChoice) =>
    inTurn(async () => {
      const ctx = deps.getCtx()
      const reading = deps.places?.current() ?? null
      if (ctx === null || reading === null) throw AppError.invalidInput('Aleph doesn’t know where this computer is yet.')
      return nameWhereYouStand(ctx, { name, choice }, reading, { lookup: lookupPlace, centre: lookupCentre })
    }),
  )
  // The Map (docs/plans/map-section.md): whether it draws detail from the
  // web, this Mac's, and what it keeps of it. A change reaches every window,
  // whose map draws from the web or stops at once.
  handleFromApp('aleph:get_map_settings', () => readMapSettings(deps.preferences?.get().map))
  handleFromApp('aleph:set_map_settings', (_e, patch: unknown) => {
    const next = readMapSettings({ ...readMapSettings(deps.preferences?.get().map), ...(patch !== null && typeof patch === 'object' ? patch : {}) })
    deps.preferences?.set({ map: next })
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('aleph:map-settings-changed', next)
    return next
  })
  handleFromApp('aleph:map_kept', () => deps.mapPieces?.()?.keptSummary() ?? { pieces: 0, bytes: 0 })
  // Settings › Features (your answers of 2026-11-18): the Graph and the Map,
  // this computer's. The Graph off stops its upkeep as you write; on again,
  // it is built from the index before the answer, each node where it was. A
  // change reaches every window, which drops or brings back every way to it.
  handleFromApp('aleph:get_features', () => readFeatures(deps.preferences?.get().features))
  handleFromApp('aleph:set_features', (_e, patch: unknown) =>
    inTurn(() => {
      const next = readFeatures({ ...readFeatures(deps.preferences?.get().features), ...(patch !== null && typeof patch === 'object' ? patch : {}) })
      deps.preferences?.set({ features: next })
      const ctx = deps.getCtx()
      if (ctx !== null) keepGraph(ctx.db, next.graph)
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('aleph:features-changed', next)
      return next
    }),
  )
  // The map's search of the world (part 4): Photon, after the yes; and a
  // place it found added to yours, named above by the lookup Places uses.
  const worldOn = () => readMapSettings(deps.preferences?.get().map).world === 'on'
  handleFromApp('aleph:search_world', async (_e, args: { query?: unknown; near?: unknown } | undefined) => {
    if (!worldOn() || typeof args?.query !== 'string') return []
    const near = args.near as { lat?: unknown; lon?: unknown } | null | undefined
    const point = near != null && typeof near.lat === 'number' && typeof near.lon === 'number' ? { lat: near.lat, lon: near.lon } : null
    return searchWorld(args.query, point, app.getLocale(), async (url, headers) => {
      const res = await net.fetch(url, { headers })
      if (!res.ok) throw new Error(`Photon answered ${res.status}`)
      return res.json()
    }, 'Aleph')
  })
  handleFromApp('aleph:add_world_place', (_e, pick: WorldPlace | undefined) =>
    inTurn(async () => {
      const ctx = deps.getCtx()
      if (ctx === null) throw noWorkspace()
      if (!worldOn()) throw AppError.invalidInput('Searching places in the world is off')
      const valid = typeof pick?.name === 'string' && pick.name.trim() !== '' && Number.isFinite(pick.lat) && Number.isFinite(pick.lon)
      if (!valid) throw AppError.invalidInput('Not a place')
      return addWorldPlace(ctx, { ...pick, name: pick.name.trim() }, lookupPlace, lookupCentre)
    }),
  )
  handleFromApp('aleph:map_offline', () => deps.mapPieces?.()?.isOffline() ?? false)
  handleFromApp('aleph:clear_map_kept', () => deps.mapPieces?.()?.clear() ?? { pieces: 0, bytes: 0 })
  // Settings › Connections (docs/plans/mcp-and-api.md).
  handleFromApp('aleph:get_connections', () => deps.connections?.state() ?? null)
  handleFromApp('aleph:set_connections', (_e, patch: { mcp?: boolean; api?: boolean }) => deps.connections?.set(patch) ?? null)
  handleFromApp('aleph:new_connection_token', () => deps.connections?.newToken() ?? null)
  // Claude Desktop's settings file (docs/plans/claude-desktop-setup.md): Set up, Remove, and Show in Finder when it can't be read.
  handleFromApp('aleph:set_up_claude_desktop', () => deps.connections?.setUpClaudeDesktop() ?? null)
  handleFromApp('aleph:remove_from_claude_desktop', () => deps.connections?.removeFromClaudeDesktop() ?? null)
  handleFromApp('aleph:show_claude_desktop_file', () => {
    const file = deps.connections?.claudeDesktopFile() ?? null
    if (file !== null) shell.showItemInFolder(file)
  })
  handleFromApp('aleph:set_keymap', (event, keymap: unknown) => {
    const clean = splitKeymap(readKeymap(keymap)).global
    deps.preferences?.set({ keymap: clean })
    // Every other window keeps its own copy, read as it loaded: quick
    // capture and a second window take the new keys at once (2026-10-11).
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents !== event.sender) win.webContents.send('aleph:keymap-changed', clean)
    }
    // Quick capture's key is a global one, which the main process holds (W2).
    refreshCaptureKey()
  })

  // Web embeds (MD3, docs/plans/media-figures.md): each site's switch, and a
  // link's preview, read for a card a window shows. They are the workspace's
  // settings: a change made in one window, quick capture's included, shows
  // in all (2026-10-11).
  handleFromApp('aleph:set_preview_site', (_e, site: string, answer: unknown) =>
    inTurn(() => {
      const dir = openDir()
      if (dir === null || typeof site !== 'string' || site === '') return null
      const next = updateWorkspaceSettings(dir, ({ previews }) => {
        const sites = { ...previews.sites }
        if (answer === null) delete sites[site]
        else sites[site] = answer === true
        return { previews: { ...previews, sites } }
      })
      tellWindows(next)
      return next
    }),
  )
  // A card shown keeps its page for the phone's snapshot, and its picture in the workspace's folder; one taken off or read afresh forgets both (backlog #1772, #1788).
  handleFromApp('aleph:link_preview', (_e, url: string) => linkPreview(String(url)).then((p) => keepLinkPreview(deps.appDataDir, p, deps.getWorkspaceDir())))
  handleFromApp('aleph:forget_link_preview', (_e, url: string) => {
    const address = String(url)
    forgetLinkPreview(address)
    forgetKeptLinkPreview(deps.appDataDir, address, deps.getWorkspaceDir())
  })
  // The phone's copy of a card's picture (backlog #1788): the window asks whether the folder lacks it, makes it on a
  // worker of its own, and hands its bytes here, where they are only written; this process decodes nothing.
  handleFromApp('aleph:link_picture_wanted', (_e, url: unknown) => typeof url === 'string' && linkPictureWanted(deps.appDataDir, deps.getWorkspaceDir(), url))
  handleFromApp('aleph:write_link_picture', (_e, url: unknown, bytes: unknown) => {
    const given = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes instanceof Uint8Array ? bytes : null
    if (typeof url !== 'string' || given === null) return false
    return keepLinkPictureBytes(deps.appDataDir, deps.getWorkspaceDir(), url, given)
  })
  // A site's icon, before each of its links' pills, where it shows (`siteIconShows`, docs/plans/web-link-pill.md).
  handleFromApp('aleph:site_icon', (_e, site: string) => siteIcon(deps.appDataDir, previews(), String(site)))
  // Settings › Previews' switch (docs/plans/web-link-pill.md): a link gets its preview automatically, from every site not switched off.
  handleFromApp('aleph:set_previews_on', (_e, on: unknown) =>
    inTurn(() => {
      const dir = openDir()
      if (dir === null) return null
      const next = updateWorkspaceSettings(dir, ({ previews }) => ({ previews: { ...previews, on: on === true } }))
      tellWindows(next)
      return next
    }),
  )
}
