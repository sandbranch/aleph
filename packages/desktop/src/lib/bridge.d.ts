// The preload bridge's shape, as the window sees it (`electron/preload/index.ts`):
// what `window.aleph` offers. Only `lib/ipc.ts` and the services call it
// (rule §1). Kept apart from the wrappers so the bridge's type is one file's
// work.

import type {
  AddedPlace,
  NameChoice,
  NamedHere,
  WorkspaceRenameResult,
  AssetStorageStats,
  CaptureDraft,
  CaptureKeyStatus,
  ChangeSet,
  ConnectionStep,
  ConnectionsState,
  CopiedRows,
  CopyRowsRequest,
  Features,
  IdentityResult,
  IdentityView,
  KeepEstimate,
  KeepParts,
  KeepProgress,
  KeptPage,
  KeptPageRef,
  Keymap,
  LinkPreview,
  LongWriteProgress,
  MapKept,
  MapSettings,
  RecentWorkspace,
  RenamedAsset,
  SavedAsset,
  ThemePreference,
  TrashedAssets,
  UnreadFile,
  UpdateAnswer,
  UpdateState,
  WorkspaceReload,
  WorkspaceSettings,
  WorkspaceStatus,
  WorldPlace,
} from '@aleph/shared'
import type { PlacesSettings } from './ipc.js'

declare global {
  interface Window {
    aleph: {
      /** The efficiency audit's switch (`lib/audit.ts`). */
      audit?: boolean
      verifyChanges?: boolean
      /** The app clock's offset in milliseconds (`@aleph/shared`'s clock.ts); 0 or absent on the real clock. */
      clockOffset?: number
      invoke<T>(channel: string, args?: Record<string, unknown>): Promise<T>
      invokeAnswer?<T>(channel: string, args?: Record<string, unknown>): Promise<{ value: T; upTo: number | null }>
      invokeMany?(
        calls: Array<[string, Record<string, unknown>]>,
      ): Promise<{ answers: Array<{ ok: boolean; value?: unknown; error?: string }>; upTo: number | null }>
      reportChangeMiss?(text: string): Promise<void>
      onGraphChanged(callback: (change: ChangeSet) => void): () => void
      onWorkspaceReloaded?(callback: (reload: WorkspaceReload) => void): () => void
      onWorkspaceStatusChanged?(callback: (status: WorkspaceStatus) => void): () => void
      onLongWrite?(callback: (progress: LongWriteProgress) => void): () => void
      cancelLongWrite?(id: number): Promise<boolean>
      onWorkspaceLeftOut?(callback: (files: string[]) => void): () => void
      takeLeftOutFiles?(): Promise<string[]>
      onWorkspaceUnread?(callback: (files: UnreadFile[]) => void): () => void
      takeUnreadFiles?(): Promise<UnreadFile[]>
      onNewTab(callback: () => void): () => void
      onOpenBlock(callback: (blockId: string) => void): () => void
      takeOpenUrl(): Promise<string | null>
      onCloseTab(callback: () => void): () => void
      windowId(): Promise<number>
      closeWindow(): Promise<void>
      newWindow?(): Promise<void>
      openCapture(): Promise<void>
      captureReady(): Promise<boolean>
      captureDraft(): Promise<CaptureDraft | null>
      saveCaptureDraft(draft: CaptureDraft | null): Promise<void>
      captureDone(): Promise<void>
      captureMouse(through: boolean): Promise<void>
      captureKeyStatus(): Promise<CaptureKeyStatus>
      onCaptureBegin(callback: () => void): () => void
      onCapturePause(callback: () => void): () => void
      onOpenSettings(callback: () => void): () => void
      onExportPage(callback: (kind: string) => void): () => void
      exportDocument(blockId: string, kind: string): Promise<{ file: string } | null>
      printPage(): Promise<boolean>
      copyRowsSync(request: CopyRowsRequest & { atVersion?: string }): CopiedRows
      onSelectAll(callback: () => void): () => void
      onPasteAsClones(callback: () => void): () => void
      triggerPaste(): Promise<void>
      onWritingMode(callback: () => void): () => void
      writingModeState(on: boolean, takes: boolean): void
      windowButtons(visible: boolean): void
      getOrgPath(): Promise<string>
      getWorkspaceStatus(): Promise<{ path: string | null; dir: string | null; status: string }>
      skipBaseWait(): Promise<void>
      openWorkspaceDir(dir: string): Promise<void>
      createWorkspace(dir: string): Promise<void>
      listRecentWorkspaces(): Promise<RecentWorkspace[]>
      forgetRecentWorkspace(path: string): Promise<void>
      revealWorkspace(path: string): Promise<void>
      revealStartupLog(): Promise<void>
      openUrl(url: string): Promise<void>
      saveAsset(name: string, bytes: ArrayBuffer): Promise<SavedAsset>
      pickAttachments(): Promise<SavedAsset[]>
      pickCover(): Promise<SavedAsset | null>
      keepCardThumb(relPath: string, bytes: ArrayBuffer): Promise<boolean>
      assetStorageStats(): Promise<AssetStorageStats>
      trashUnusedAssets(names: string[]): Promise<TrashedAssets>
      revealAssets(relPaths: string[]): Promise<void>
      renameAsset(relPath: string, newName: string): Promise<RenamedAsset>
      openAsset(relPath: string): Promise<void>
      revealAsset(relPath: string): Promise<void>
      pickExistingWorkspace(): Promise<string | null>
      pickNewWorkspaceFolder(): Promise<string | null>
      setTheme(preference: ThemePreference): Promise<void>
      onThemeChanged(callback: (preference: string) => void): () => void
      beginTheme?(preference: string): Promise<{ scheme: 'light' | 'dark'; material: boolean }>
      workspaceSettingsSync?(): WorkspaceSettings
      getWorkspaceSettings(): Promise<WorkspaceSettings>
      setWorkspaceSettings(patch: Partial<WorkspaceSettings>): Promise<WorkspaceSettings>
      renameWorkspace?(name: string | null): Promise<WorkspaceRenameResult>
      onWorkspaceSettingsChanged(callback: (settings: WorkspaceSettings) => void): () => void
      getKeymap(): Promise<Keymap>
      setKeymap(keymap: Keymap): Promise<void>
      onKeymapChanged(callback: (keymap: Keymap) => void): () => void
      getPlaces(): Promise<PlacesSettings | null>
      setPlaces(patch: Partial<PlacesSettings>): Promise<PlacesSettings | null>
      placeReading(reading: { lat: number; lon: number; accuracy: number }): Promise<void>
      namePlaceHere(name: string, choice?: NameChoice): Promise<NamedHere>
      openLocationSettings(): Promise<boolean>
      getMapSettings(): Promise<MapSettings>
      setMapSettings(patch: Partial<MapSettings>): Promise<MapSettings>
      onMapSettingsChanged(callback: (settings: MapSettings) => void): () => void
      getFeatures(): Promise<Features>
      setFeatures(patch: Partial<Features>): Promise<Features>
      onFeaturesChanged(callback: (features: Features) => void): () => void
      mapKept(): Promise<MapKept>
      mapOffline(): Promise<boolean>
      onMapOffline(callback: (offline: boolean) => void): () => void
      searchWorld(query: string, near: { lat: number; lon: number } | null): Promise<WorldPlace[]>
      addWorldPlace(pick: WorldPlace): Promise<AddedPlace>
      clearMapKept(): Promise<MapKept>
      keepPageEstimate(url: string): Promise<KeepEstimate>
      keepPage(request: { url: string; title: string; parts: KeepParts }): Promise<KeptPage>
      keptPagesOf(url: string): Promise<KeptPageRef[]>
      siteIcon(site: string): Promise<string | null>
      onKeepPageProgress(callback: (progress: KeepProgress) => void): () => void
      getConnections(): Promise<ConnectionsState | null>
      setConnections(patch: { mcp?: boolean; api?: boolean }): Promise<ConnectionsState | null>
      newConnectionToken(): Promise<ConnectionsState | null>
      setUpClaudeDesktop(): Promise<ConnectionsState | null>
      removeFromClaudeDesktop(): Promise<ConnectionsState | null>
      showClaudeDesktopFile(): Promise<void>
      onConnectionStep(callback: (step: ConnectionStep) => void): () => void
      updateState(): Promise<UpdateAnswer>
      checkForUpdates(): Promise<void>
      downloadUpdate(): Promise<void>
      installUpdate(): Promise<void>
      setUpdateAuto(on: boolean): Promise<UpdateAnswer>
      onUpdateState(callback: (state: UpdateState) => void): () => void
      /** The identity service (docs/plans/n1-identity.md, 4.5; `lib/identity-ipc.ts` wraps these). */
      identityState(): Promise<IdentityView>
      identityUnlock(passphrase: string): Promise<IdentityResult>
      identityCreate(passphrase: string | null): Promise<IdentityResult<{ words: string[] }>>
      identitySheet(): Promise<IdentityResult<{ words: string[] }>>
      identityChallenge(): Promise<IdentityResult<{ ask: number[] }>>
      identityConfirmSheet(answers: string[]): Promise<IdentityResult>
      identityRecover(text: string, passphrase: string | null, other: boolean): Promise<IdentityResult>
      identityAsk(): Promise<IdentityResult>
      identityCancelAsk(): Promise<IdentityResult>
      identityApprove(words: string[]): Promise<IdentityResult<{ name: string }>>
      identityRemove(device: string): Promise<IdentityResult>
      identityRejoin(): Promise<IdentityResult>
      identityForgetKey(): Promise<IdentityResult>
      onIdentityChanged(callback: () => void): () => void
      setPreviewSite(site: string, answer: boolean | null): Promise<WorkspaceSettings | null>
      linkPreview(url: string): Promise<LinkPreview | null>
      forgetLinkPreview?(url: string): Promise<unknown>
      /** The phone's copy of a card's picture (backlog #1788): whether the folder lacks it, and its bytes to write. */
      linkPictureWanted?(url: string): Promise<boolean>
      writeLinkPicture?(url: string, bytes: ArrayBuffer): Promise<boolean>
      setPreviewsOn(on: boolean): Promise<WorkspaceSettings | null>
    }
  }
}
