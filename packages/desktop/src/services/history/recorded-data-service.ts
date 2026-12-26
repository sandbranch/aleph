import type { TrashRestoreUndo, ChildrenWindowRead, ClearedTemplateMark, EntriesWindowRead, KeepTrailRequest, MoveFill, OutlineEdit, OwnTagRole, RebindText, RemovedRow, ReplaceTrailPathRequest, WorkspaceReload, LongWriteProgress, WorkspaceOp, UnreadFile } from '@aleph/shared'
import type {
  HiddenBlockField,
  RestoreReceipt,
  ActivityReport,
  RelabelReceipt,
  SetTagTaskResult,
  TagTaskSetting,
  TagTextBy,
  TaskBoxChange,
  TagBackItem,
  SetFieldReceipt,
  SetFieldRequest,
  TaskFieldSnapshot,
  RepeatReceipt,
  AddedTag,
  PropertyValueCount,
  Block,
  NodeNames,
  BoundFieldRow,
  PromotedAdhocKey,
  TagContainerKind,
  BlockKind,
  BlockProperty,
  FieldAddress,
  BlockReferences,
  BlockTag,
  BlockWithPlacement,
  CaptureDraft,
  CalendarPath,
  GraphFound,
  GraphNames,
  GraphOpen,
  GraphMembership,
  GraphPlaces,
  GraphSlots,
  Placement,
  PropertyDefinition,
  PropertyDefinitionPatch,
  TagFieldSettingPatch,
  PropertyValue,
  SearchQuery,
  BlockView,
  TagSchemaProperty,
  UnlinkedMentions,
  DissolvedLibraryNode,
  TaskState,
  CopyRowsRequest,
  PasteRowsRequest,
  PasteReceipt,
  DuplicateRowsRequest,
  DateRepeatChange,
} from '@aleph/shared'
import type * as ipc from '../../lib/ipc.js'
import type { UpdateBlockOpts } from '../../lib/ipc.js'
import type { LocalDataService } from '../local-data-service.js'
import { historyStore } from './history-store.js'
import { mirrorBlockTexts } from './dom-writes.js'
import { flushTextEdit, rebaseTextEdit } from './text-edit-coalesce.js'
import type { Command } from './types.js'
import { bridgeBump } from '../data-version-bridge.js'
import { FAVORITES_BLOCK_ID, LAST_POSITION } from '@aleph/shared'

/**
 * Decorates a raw LocalDataService and pushes typed history commands for each
 * mutating call. Pre-state is captured inline via the underlying reads where
 * possible. Methods whose pre-state can't be derived from the inputs alone
 * (movePlacement, removePlacement, removePropertyValue, reorderPropertyValues,
 * rebindPropertyValueRef, convertToClone, reifyPlacementToWrapper, restoreBlock)
 * bypass auto-recording.
 * Callers use the explicit `record*` helpers in `./record.ts` for those.
 */
export class RecordedLocalDataService implements LocalDataService {
  constructor(private raw: LocalDataService) {}

  // ---- read-only pass-throughs ----
  getBlock(id: string) { return this.raw.getBlock(id) }
  existingBlocks(ids: string[]) { return this.raw.existingBlocks(ids) }
  // Bytes on disk, outside history by design (docs/plans/attachments.md):
  // undo of the insert removes the link and leaves the file. Widths are a
  // local convenience beside graph positions, outside history too.
  saveAsset(name: string, bytes: ArrayBuffer) { return this.raw.saveAsset(name, bytes) }
  pickAttachments() { return this.raw.pickAttachments() }
  assetStorageStats() { return this.raw.assetStorageStats() }
  trashUnusedAssets(names: string[]) { return this.raw.trashUnusedAssets(names) }
  // A rename is a step (docs/plans/clones-pills-links.md): the typing so far
  // is one before it, and the texts its links moved in are the baseline of
  // the typing after it.
  async renameAsset(relPath: string, newName: string) {
    flushTextEdit()
    const renamed = await this.raw.renameAsset(relPath, newName)
    if (renamed.relPath === relPath) return renamed
    mirrorBlockTexts(renamed.touched, rebaseTextEdit)
    push({ kind: 'renameAsset', from: relPath, to: renamed.relPath, blocks: renamed.touched.map((t) => t.id) }, null)
    // The texts it rewrote land with their change set.
    bridgeBump()
    return renamed
  }
  openAsset(relPath: string) { return this.raw.openAsset(relPath) }
  revealAsset(relPath: string) { return this.raw.revealAsset(relPath) }
  revealAssets(relPaths: string[]) { return this.raw.revealAssets(relPaths) }
  getAssetWidth(blockId: string, path: string) { return this.raw.getAssetWidth(blockId, path) }
  setAssetWidth(blockId: string, path: string, width: number | null) { return this.raw.setAssetWidth(blockId, path, width) }
  getChildren(parentId: string | null) { return this.raw.getChildren(parentId) }
  getChildUnder(parentId: string, blockId: string) { return this.raw.getChildUnder(parentId, blockId) }
  getChildrenOf(parentIds: Array<string | null>) { return this.raw.getChildrenOf(parentIds) }
  readChildrenWindows(reads: ChildrenWindowRead[]) { return this.raw.readChildrenWindows(reads) }
  getListCounts(ids: string[]) { return this.raw.getListCounts(ids) }
  holdFilterRow(list: string, row: string | null) { return this.raw.holdFilterRow(list, row) }
  applyConnectionOps(ops: WorkspaceOp[], app: string | null) { return this.raw.applyConnectionOps(ops, app) }
  getListFilterCounts(list: string, orphansOnly = false) { return this.raw.getListFilterCounts(list, orphansOnly) }
  placementsUnder(rootId: string, placementIds: string[]) { return this.raw.placementsUnder(rootId, placementIds) }
  countRowsUnder(blockIds: string[]) { return this.raw.countRowsUnder(blockIds) }
  getBlockReferences(
    blockId: string,
    mentionsLimit: number, mentionsOffset: number,
    clonesLimit: number, clonesOffset: number,
    propertyLimit: number, propertyOffset: number,
    currentParentId: string | null,
  ): Promise<BlockReferences> {
    return this.raw.getBlockReferences(
      blockId, mentionsLimit, mentionsOffset, clonesLimit, clonesOffset,
      propertyLimit, propertyOffset, currentParentId,
    )
  }
  getUnlinkedMentions(blockId: string, limit: number, offset: number): Promise<UnlinkedMentions> {
    return this.raw.getUnlinkedMentions(blockId, limit, offset)
  }
  mentionsUnlinked(blockId: string, ids: string[]): Promise<boolean> {
    return this.raw.mentionsUnlinked(blockId, ids)
  }
  getBlockTags(blockId: string): Promise<BlockTag[]> { return this.raw.getBlockTags(blockId) }
  searchBlocks(query: string) { return this.raw.searchBlocks(query) }
  searchAll(query: string, limit: number) { return this.raw.searchAll(query, limit) }
  semanticStatus() { return this.raw.semanticStatus() }
  listDevices() { return this.raw.listDevices() }
  recentBlocks() { return this.raw.recentBlocks() }
  findPropertyOwner(blockId: string) { return this.raw.findPropertyOwner(blockId) }
  readTrashWindows(windows: ReadonlyArray<readonly [number, number]>) { return this.raw.readTrashWindows(windows) }
  onWorkspaceReloaded(callback: (reload: WorkspaceReload) => void) { return this.raw.onWorkspaceReloaded(callback) }
  onTrashChange(callback: (named: ReadonlySet<string> | null) => void) { return this.raw.onTrashChange(callback) }
  onWorkspaceLeftOut(callback: (files: string[]) => void) { return this.raw.onWorkspaceLeftOut(callback) }
  onWorkspaceUnread(callback: (files: UnreadFile[]) => void) { return this.raw.onWorkspaceUnread(callback) }
  onLongWrite(callback: (progress: LongWriteProgress) => void) { return this.raw.onLongWrite(callback) }
  // A cancel writes nothing it keeps: the write it stops leaves no step (EA15d part 4).
  cancelLongWrite(id: number) { return this.raw.cancelLongWrite(id) }
  /**
   * Restore from the Trash view (TV1): one undo step, none for a tag that
   * joined a live tag of its name and is gone. The links it put back, and
   * the row and field a value's entry left, go in the step, so its undo
   * takes them out again (docs/plans/restore-puts-links-back.md).
   */
  async restoreFromTrash(blockId: string) {
    // The typing so far is a step of its own, before the Restore's.
    flushTextEdit()
    const restored = await this.raw.restoreFromTrash(blockId)
    const { relinked, from } = restored
    // The rows it relinked show their links, open in an editor too.
    if (relinked !== null) mirrorBlockTexts(relinked.mentions.map((m) => ({ id: m.blockId, content: m.linked })), (id, content) => { historyStore.rebaseText(id, content) })
    if (restored.joinedInto === null) historyStore.run({ kind: 'restoreFromTrash', blockId, ...(relinked ? { relinked } : {}), ...(from ? { from } : {}) }, blockId)
    return restored
  }
  unrestoreFromTrash(undo: TrashRestoreUndo) { return this.raw.unrestoreFromTrash(undo) }
  // Gone for good: no undo step, as the view asks first.
  deleteForGood(ids: string[]) { return this.raw.deleteForGood(ids) }
  emptyTrash() { return this.raw.emptyTrash() }
  isBlockTrashed(blockId: string) { return this.raw.isBlockTrashed(blockId) }
  // Recorded by the note run in text-edit-coalesce, one step per editing run.
  setBlockNote(id: string, note: string) { return this.raw.setBlockNote(id, note) }
  // Recorded by `recordSetTaskState`: the row knows the state it had.
  setTaskState(id: string, state: TaskState | null) { return this.raw.setTaskState(id, state) }
  restoreTaskFields(snapshots: TaskFieldSnapshot[]) { return this.raw.restoreTaskFields(snapshots) }
  undoRepeat(receipt: RepeatReceipt) { return this.raw.undoRepeat(receipt) }
  getTagTask(tagId: string) { return this.raw.getTagTask(tagId) }
  // Recorded by `recordSetTagTask`, which has the receipt.
  setTagTask(tagId: string, setting: TagTaskSetting | null) { return this.raw.setTagTask(tagId, setting) }
  undoTagTask(tagId: string | null, receipt: SetTagTaskResult) { return this.raw.undoTagTask(tagId, receipt) }
  readEntriesWindows(reads: EntriesWindowRead[]) { return this.raw.readEntriesWindows(reads) }
  searchTags(query: string) { return this.raw.searchTags(query) }
  getTagsWithProperties(propertyIds: string[]) { return this.raw.getTagsWithProperties(propertyIds) }
  getTagFieldIds(tag: string) { return this.raw.getTagFieldIds(tag) }
  getTagSchema(tag: string): Promise<TagSchemaProperty[]> { return this.raw.getTagSchema(tag) }
  getBlockProperties(blockId: string): Promise<BlockProperty[]> {
    return this.raw.getBlockProperties(blockId)
  }
  getEmptyField(blockId: string, propertyId: string): Promise<BlockProperty | null> {
    return this.raw.getEmptyField(blockId, propertyId)
  }
  getPlacementCount(blockId: string) { return this.raw.getPlacementCount(blockId) }
  getRenderingCount(blockId: string) { return this.raw.getRenderingCount(blockId) }
  getPlaceCount(blockId: string) { return this.raw.getPlaceCount(blockId) }
  getReferenceCount(blockId: string) { return this.raw.getReferenceCount(blockId) }
  isClonePlacement(placementId: string) { return this.raw.isClonePlacement(placementId) }
  linkRowCloneOf(blockId: string, target: string) { return this.raw.linkRowCloneOf(blockId, target) }
  getPropertyValueCounts(propertyId: string): Promise<PropertyValueCount[]> { return this.raw.getPropertyValueCounts(propertyId) }
  getBlockRow(blockId: string): Promise<BlockWithPlacement | null> { return this.raw.getBlockRow(blockId) }
  getPropertyValueSuggestions(propertyDefId: string, query: string, excludeBlockId: string | null): Promise<Block[]> {
    return this.raw.getPropertyValueSuggestions(propertyDefId, query, excludeBlockId)
  }
  getPropertyDefinitions(): Promise<PropertyDefinition[]> { return this.raw.getPropertyDefinitions() }
  getPropertyDefinition(id: string): Promise<PropertyDefinition> { return this.raw.getPropertyDefinition(id) }
  getOrCreateToday(): Promise<CalendarPath> { return this.raw.getOrCreateToday() }
  peekToday(): Promise<CalendarPath | null> { return this.raw.peekToday() }
  getOrCreateDate(year: number, month: number, day: number): Promise<CalendarPath> {
    return this.raw.getOrCreateDate(year, month, day)
  }
  getDayRows(year: number, month: number) { return this.raw.getDayRows(year, month) }
  isCalendarBlock(blockId: string) { return this.raw.isCalendarBlock(blockId) }
  getBlockAncestors(blockId: string) { return this.raw.getBlockAncestors(blockId) }
  getBlockBreadcrumbs(blockId: string): Promise<ipc.BlockBreadcrumbs> {
    return this.raw.getBlockBreadcrumbs(blockId)
  }
  openGraph(): Promise<GraphOpen> { return this.raw.openGraph() }
  graphNames(slots: readonly number[]): Promise<GraphNames> { return this.raw.graphNames(slots) }
  graphSlots(ids: readonly string[]): Promise<GraphSlots> { return this.raw.graphSlots(ids) }
  findGraphNodes(query: string): Promise<GraphFound> { return this.raw.findGraphNodes(query) }
  getGraphMembership(ids: readonly string[]): Promise<GraphMembership> { return this.raw.getGraphMembership(ids) }
  getSearchQuery(blockId: string): Promise<SearchQuery | null> { return this.raw.getSearchQuery(blockId) }
  executeSearchQuery(blockId: string, query: SearchQuery) {
    return this.raw.executeSearchQuery(blockId, query)
  }

  // ---- non-undoable mutations (no inverse needed) ----
  saveGraphPlaces(places: GraphPlaces) { return this.raw.saveGraphPlaces(places) }
  clearGraphPositions() { return this.raw.clearGraphPositions() }
  // Schema/definition mutations: not user-recoverable today; left as raw passes.
  removeSchemaProperty(tag: string, key: string) { return this.raw.removeSchemaProperty(tag, key) }
  async addTagProperty(tag: string, propertyId: string) {
    const result = await this.raw.addTagProperty(tag, propertyId)
    push({ kind: 'addTagProperty', tag, propertyId })
    return result
  }
  async removeTagProperty(tag: string, propertyId: string) {
    // Pair-symmetric with addTagProperty: undo binds the property to the
    // tag again, and a block's filled field reads as the tag's again (P3:
    // fields are read from the tags). See history-store.ts removeTagProperty.
    const result = await this.raw.removeTagProperty(tag, propertyId)
    push({ kind: 'removeTagProperty', tag, propertyId })
    return result
  }
  updateTagPropertyRequired(tag: string, propertyId: string, required: boolean) {
    return this.raw.updateTagPropertyRequired(tag, propertyId, required)
  }
  reorderTagProperties(tag: string, orderedPropertyIds: string[]) {
    return this.raw.reorderTagProperties(tag, orderedPropertyIds)
  }
  getMissingRequiredProps(blockId: string, tag: string) {
    return this.raw.getMissingRequiredProps(blockId, tag)
  }
  createPropertyDefinition(name: string, propType: string, multi: boolean) {
    return this.raw.createPropertyDefinition(name, propType, multi)
  }
  updatePropertyDefinition(id: string, patch: PropertyDefinitionPatch) {
    return this.raw.updatePropertyDefinition(id, patch)
  }
  // Recorded by `usePropertyDefinitions`, as a definition's update is.
  setTagFieldSetting(propertyId: string, tag: string, patch: TagFieldSettingPatch) {
    return this.raw.setTagFieldSetting(propertyId, tag, patch)
  }
  countFieldDefaultFill(propertyId: string) { return this.raw.countFieldDefaultFill(propertyId) }
  // Recorded by `recordFillFieldDefault`, which keeps the values written.
  fillFieldDefault(propertyId: string) { return this.raw.fillFieldDefault(propertyId) }
  deletePropertyDefinition(id: string) { return this.raw.deletePropertyDefinition(id) }
  getOptionsContainer(defId: string) { return this.raw.getOptionsContainer(defId) }
  bindTypedFieldRow(blockId: string, defId?: string | null) { return this.raw.bindTypedFieldRow(blockId, defId) }
  searchFieldCandidates(tag: string, query: string) { return this.raw.searchFieldCandidates(tag, query) }
  // Recorded by `recordPromoteAdhocKey`, which owns the receipt.
  promoteAdhocKey(key: string) { return this.raw.promoteAdhocKey(key) }
  getBareKeys() { return this.raw.getBareKeys() }
  unpromoteAdhocKey(receipt: PromotedAdhocKey) { return this.raw.unpromoteAdhocKey(receipt) }
  // The next five are recorded by their callers, which own the receipts —
  // `Outliner`'s labelled add rows and `OutlineItem`'s blur and menu.
  addTagSlotRow(tagBlockId: string, kind: TagContainerKind) { return this.raw.addTagSlotRow(tagBlockId, kind) }

  // ---- bypass auto-record (callers use ./record.ts helpers when they want history) ----
  movePlacement(
    placementId: string,
    newParentId: string | null,
    newPosition: string,
    undoingPromotion?: boolean,
    restoringLibrary?: boolean,
    fill?: MoveFill,
  ) {
    return this.raw.movePlacement(placementId, newParentId, newPosition, undoingPromotion, restoringLibrary, fill)
  }
  // Recorded at the key by `editAtKey` (../outline-edit.ts), which knows the step.
  applyOutlineEdit(edit: OutlineEdit) {
    return this.raw.applyOutlineEdit(edit)
  }
  childPlaces(parentId: string) {
    return this.raw.childPlaces(parentId)
  }
  madeUnder(ids: string[]) {
    return this.raw.madeUnder(ids)
  }
  previewOutlineEdit(edit: OutlineEdit, parentIds: Array<string | null>) {
    return this.raw.previewOutlineEdit(edit, parentIds)
  }
  removePlacement(placementId: string) {
    return this.raw.removePlacement(placementId)
  }
  // Recorded by `recordDeleteRendering` and `recordDissolveLibraryNode`,
  // which know which command ran.
  deleteRendering(placementId: string) { return this.raw.deleteRendering(placementId) }
  deleteRenderings(placementIds: string[]) { return this.raw.deleteRenderings(placementIds) }
  trashBlocks(blockIds: string[]) { return this.raw.trashBlocks(blockIds) }
  restoreBlocks(blockIds: string[]) { return this.raw.restoreBlocks(blockIds) }
  restoreRemovedRow(row: RemovedRow) { return this.raw.restoreRemovedRow(row) }
  dissolveLibraryNode(blockId: string) { return this.raw.dissolveLibraryNode(blockId) }
  undissolveLibraryNode(receipt: DissolvedLibraryNode) { return this.raw.undissolveLibraryNode(receipt) }
  // Rows on the clipboard (docs/plans/rows-on-the-clipboard.md). A paste
  // or a Duplicate is one command, its receipt what undo hands back.
  copyRows(request: CopyRowsRequest) { return this.raw.copyRows(request) }
  async pasteRows(request: PasteRowsRequest) {
    const result = await this.raw.pasteRows(request)
    // A paste whose every row was refused changed nothing: no step (#1293).
    if (result.rows.length > 0) push({ kind: 'pasteRows', receipt: result.receipt }, result.rows[0]?.blockId ?? null)
    return result
  }
  undoPasteRows(receipt: PasteReceipt) { return this.raw.undoPasteRows(receipt) }
  redoPasteRows(receipt: PasteReceipt) { return this.raw.redoPasteRows(receipt) }
  async duplicateRows(request: DuplicateRowsRequest) {
    const result = await this.raw.duplicateRows(request)
    push({ kind: 'pasteRows', receipt: result.receipt }, result.rows[0]?.blockId ?? null)
    return result
  }
  libraryNodeUsage(blockId: string) { return this.raw.libraryNodeUsage(blockId) }
  // A pin is a placement under Favorites: undo takes it off, or puts it
  // back where it was in the list.
  async pinBlock(blockId: string) {
    const placement = await this.raw.pinBlock(blockId)
    historyStore.run(
      { kind: 'createPlacement', placementId: placement.id, blockId, parentId: FAVORITES_BLOCK_ID, position: placement.position },
      blockId,
    )
    return placement
  }
  async unpinBlock(blockId: string) {
    const pin = (await this.raw.getPinnedBlocks()).find(p => p.block.id === blockId)?.placement
    await this.raw.unpinBlock(blockId)
    if (pin) {
      historyStore.run(
        { kind: 'removePlacement', placementId: pin.id, blockId, parentId: FAVORITES_BLOCK_ID, position: pin.position },
        blockId,
      )
    }
  }
  getPinnedBlocks() { return this.raw.getPinnedBlocks() }
  removePropertyValue(valueId: string, trashNode?: boolean) {
    return this.raw.removePropertyValue(valueId, trashNode)
  }
  restoreRemovedValue(field: FieldAddress, value: string, refBlockId: string | null, trashed: string) {
    return this.raw.restoreRemovedValue(field, value, refBlockId, trashed)
  }
  // Not undo steps yet: the field's values need a snapshot to come back
  // (TASKS.md, undo coverage). A hidden tag field comes back, empty, from
  // the section's tray.
  // "Remove from this block": one undo step, the field's rows kept in the receipt.
  async hideBlockField(blockId: string, propertyId: string | null, key: string | null = null) {
    const receipt = await this.raw.hideBlockField(blockId, propertyId, key)
    if (receipt.row !== null || receipt.hidden) historyStore.run({ kind: 'hideBlockField', receipt }, blockId)
    return receipt
  }
  unhideBlockField(receipt: HiddenBlockField) { return this.raw.unhideBlockField(receipt) }
  showBlockField(blockId: string, propertyId: string) {
    return this.raw.showBlockField(blockId, propertyId)
  }
  reorderPropertyValues(propertyId: string, valueIds: string[]) {
    return this.raw.reorderPropertyValues(propertyId, valueIds)
  }
  rebindPropertyValueRef(valueId: string, newRefBlockId: string, label: string, fromTrash?: boolean, text?: RebindText) {
    return this.raw.rebindPropertyValueRef(valueId, newRefBlockId, label, fromTrash, text)
  }
  async setDatePropertyValue(valueId: string, value: string, before: string, repeat?: DateRepeatChange) {
    await this.raw.setDatePropertyValue(valueId, value, before, repeat)
    const repeated = repeat !== undefined && repeat.before !== repeat.after
    if (before !== value || repeated) {
      historyStore.run({ kind: 'setDateValue', valueId, before, after: value, ...(repeated ? { repeat } : {}) })
    }
  }
  canTick(blockId: string) { return this.raw.canTick(blockId) }
  // Restore is the inverse of trash; only the history replay should call it.
  restoreBlock(blockId: string) { return this.raw.restoreBlock(blockId) }
  takeAwayMade(blockId: string) { return this.raw.takeAwayMade(blockId) }
  takeValuesBack(valueIds: readonly string[]) { return this.raw.takeValuesBack(valueIds) }
  restoreTemplateDeclines(blockId: string, sources: readonly string[]) { return this.raw.restoreTemplateDeclines(blockId, sources) }
  // Non-trivial inverse — single callsite wraps in a manual batch + record.
  convertToClone(containerPlacementId: string, referencedBlockId: string, asReference?: boolean) {
    return this.raw.convertToClone(containerPlacementId, referencedBlockId, asReference)
  }
  // Same shape as convertToClone — handlers use the explicit `record*` helper.
  reifyPlacementToWrapper(placementId: string) {
    return this.raw.reifyPlacementToWrapper(placementId)
  }
  /** A read: the viewer's marks (MD2b). */
  listClippings(path: string, hostId: string | null) {
    return this.raw.listClippings(path, hostId)
  }

  // ---- auto-recorded mutations ----

  async createBlock(
    content: string,
    blockType: string | null,
    parentId: string | null,
    position: string,
    opts?: { origin?: string; after?: string; before?: string },
  ): Promise<BlockWithPlacement> {
    const result = await this.raw.createBlock(content, blockType, parentId, position, opts)
    push({
      kind: 'createBlock',
      blockId: result.block.id,
      placementId: result.placement.id,
      parentId,
      // The key the main process chose, when it did (`after`, `before`).
      position: opts?.after !== undefined || opts?.before !== undefined ? result.placement.position : position,
      content,
      blockType,
    }, result.block.id)
    return result
  }

  /** Undo trashes the new search and redo restores it, as for `createBlock`. */
  async createSourceSearch(defId: string): Promise<BlockWithPlacement | null> {
    const result = await this.raw.createSourceSearch(defId)
    if (result !== null) pushMade(result, '')
    return result
  }

  /**
   * Undo takes the new formula row away and redo makes it again, kind and
   * all, as for `createBlock` (FX4 2.5): the taken rows hold the block whole.
   */
  async createFieldFormula(defId: string): Promise<BlockWithPlacement | null> {
    const result = await this.raw.createFieldFormula(defId)
    if (result !== null) pushMade(result, result.block.content)
    return result
  }

  /** Undo trashes the new node and redo restores it, as for `createBlock`. */
  async createLinkTarget(content: string): Promise<BlockWithPlacement> {
    const result = await this.raw.createLinkTarget(content)
    pushMade(result, content)
    return result
  }

  async updateBlock(id: string, content: string, blockType: string | null, opts?: UpdateBlockOpts): Promise<Block> {
    let before = ''
    let beforeKind: BlockKind | null = null
    try {
      const prev = await this.raw.getBlock(id)
      before = prev.content
      beforeKind = prev.kind
    } catch {
      // why: block missing — let the raw call raise the real error.
    }
    const result = await this.raw.updateBlock(id, content, blockType, opts)
    rebaseTextEdit(id, content)
    // What the write's relabel changed, for undo to put back. A deferred
    // relabel arrives later, from `settleLabels` (`attachRelabel`).
    const receipt = opts?.labelsLater === true ? undefined : await this.raw.takeRelabelReceipt(id)
    if (before !== content || beforeKind !== (blockType as BlockKind | null)) {
      push({
        kind: 'updateBlock',
        blockId: id,
        before,
        after: content,
        beforeKind,
        afterKind: (blockType as BlockKind | null) ?? beforeKind,
        ...(receipt !== undefined ? { labels: receipt ? [receipt] : [] } : {}),
        ...(opts?.origin !== undefined ? { origin: opts.origin } : {}),
      }, id)
    }
    return result
  }

  async trashBlock(blockId: string): Promise<void> {
    await this.raw.trashBlock(blockId)
    push({ kind: 'trashBlock', blockId }, blockId)
  }

  async createPlacement(
    blockId: string,
    parentId: string | null,
    position: string,
    isReference?: boolean,
    placementId?: string,
  ): Promise<Placement> {
    const result = await this.raw.createPlacement(blockId, parentId, position, isReference, placementId)
    const cmd: Command = {
      kind: 'createPlacement',
      placementId: result.id,
      blockId,
      parentId,
      position: position === LAST_POSITION ? result.position : position,
      ...(isReference !== undefined ? { isReference } : {}),
    }
    push(cmd, blockId)
    return result
  }

  /** One step: the placement made; its undo takes it away and leaves the day. */
  async placeOnDay(blockId: string, year: number, month: number, day: number): Promise<Placement | null> {
    const placed = await this.raw.placeOnDay(blockId, year, month, day)
    if (placed !== null) {
      push({ kind: 'createPlacement', placementId: placed.id, blockId, parentId: placed.parentId, position: placed.position }, blockId)
    }
    return placed
  }

  async linkUnlinkedMention(sourceBlockId: string, targetBlockId: string): Promise<Block> {
    let beforeContent = ''
    try {
      const prev = await this.raw.getBlock(sourceBlockId)
      beforeContent = prev.content
    } catch { /* why: a block that can't be read has no before; the raw call below raises the real error. */ }
    const result = await this.raw.linkUnlinkedMention(sourceBlockId, targetBlockId)
    rebaseTextEdit(sourceBlockId, result.content)
    push({
      kind: 'linkUnlinkedMention',
      blockId: sourceBlockId,
      beforeContent,
      afterContent: result.content,
    }, sourceBlockId)
    return result
  }

  async addTag(blockId: string, tag: string): Promise<AddedTag> {
    const receipt = await this.raw.addTag(blockId, tag)
    push({ kind: 'addTag', blockId, tag, receipt }, blockId)
    return receipt
  }

  async removeTag(blockId: string, tag: string): Promise<TaskBoxChange[]> {
    const boxes = await this.raw.removeTag(blockId, tag)
    push({ kind: 'removeTag', blockId, tag, boxes }, blockId)
    return boxes
  }

  // Recorded by its caller (`commitTagName`), which makes the typing that
  // renamed the tag's row and the rename one step.
  renameTag(oldName: string, newName: string) { return this.raw.renameTag(oldName, newName) }
  listTagColors() { return this.raw.listTagColors() }
  getLinkTags(ids: string[]) { return this.raw.getLinkTags(ids) }
  listFileNodes() { return this.raw.listFileNodes() }
  listClippingIds() { return this.raw.listClippingIds() }
  listCalendarDays() { return this.raw.listCalendarDays() }
  readFormulaValues(ids: string[]) { return this.raw.readFormulaValues(ids) }
  fileNodeFor(path: string, exceptId: string) { return this.raw.fileNodeFor(path, exceptId) }
  // Choosing a colour is outside undo (docs/plans/tag-colours.md), like a pin.
  async setTagColor(tagId: string, color: string) {
    const before = (await this.raw.listTagColors()).find(c => c.tagId === tagId)?.color
    await this.raw.setTagColor(tagId, color)
    if (before !== undefined && before !== color) {
      historyStore.run({ kind: 'setTagColor', tagId, before, after: color })
    }
  }
  getClippingsTag() { return this.raw.getClippingsTag() }
  getCalendarTags() { return this.raw.getCalendarTags() }
  getDrawnTemplate(nodeId: string) { return this.raw.getDrawnTemplate(nodeId) }
  getTagChildTag(tagId: string) { return this.raw.getTagChildTag(tagId) }
  async setTagChildTag(tagId: string, childId: string | null) {
    const before = (await this.raw.getTagChildTag(tagId))?.tagId ?? null
    await this.raw.setTagChildTag(tagId, childId)
    if (before !== childId) historyStore.run({ kind: 'setTagChildTag', tagId, before, after: childId }, tagId)
  }
  getTagTextBy(tagId: string) { return this.raw.getTagTextBy(tagId) }
  /**
   * One undo step: the switch, and the `=THIS` row Formula wrote under a tag
   * with none. The row is recorded first, so a redo brings it back before
   * the switch looks for it, and an undo takes the switch off before it.
   */
  async setTagTextBy(tagId: string, by: TagTextBy): Promise<BlockWithPlacement | null> {
    const before = await this.raw.getTagTextBy(tagId)
    if (before === by) return null
    return historyStore.batch(`tag-text-${tagId}`, async () => {
      const made = await this.raw.setTagTextBy(tagId, by)
      if (made !== null) pushMade(made, made.block.content)
      historyStore.run({ kind: 'setTagTextBy', tagId, before, after: by }, tagId)
      return made
    }, tagId)
  }
  /** One undo step: building on again, whose undo stops it with the text the row had. */
  async setRowBuilding(blockId: string, on: boolean, text: string | null): Promise<void> {
    const before = (await this.raw.getBlock(blockId)).content
    await this.raw.setRowBuilding(blockId, on, text)
    historyStore.run({ kind: 'setRowBuilding', blockId, on, before }, blockId)
  }
  // The activity log and its switch are no undo steps.
  recordActivityEvent(report: ActivityReport) { return this.raw.recordActivityEvent(report) }
  getRecordActivity() { return this.raw.getRecordActivity() }
  setRecordActivity(on: boolean) { return this.raw.setRecordActivity(on) }
  listRecentNodes(limit: number) { return this.raw.listRecentNodes(limit) }
  historyVersions(blockId: string) { return this.raw.historyVersions(blockId) }
  historyOpen(commit: string, blockId: string) { return this.raw.historyOpen(commit, blockId) }
  historyClose() { return this.raw.historyClose() }
  historyCut() { return this.raw.historyCut() }
  historyTodayBlock(id: string) { return this.raw.historyTodayBlock(id) }
  // One undo step (H2): the receipt holds the rows before and after.
  async restoreVersion(scope: string, blockId: string) {
    const receipt = await this.raw.restoreVersion(scope, blockId)
    historyStore.run({ kind: 'restoreVersion', receipt, pageId: blockId }, blockId)
    return receipt
  }
  undoRestoreVersion(receipt: RestoreReceipt) { return this.raw.undoRestoreVersion(receipt) }
  redoRestoreVersion(receipt: RestoreReceipt) { return this.raw.redoRestoreVersion(receipt) }
  async setClippingsTag(tagId: string | null) {
    const before = (await this.raw.getClippingsTag())?.tagId ?? null
    await this.raw.setClippingsTag(tagId)
    if (before !== tagId) historyStore.run({ kind: 'setClippingsTag', before, after: tagId })
  }
  setOwnTagRole(role: OwnTagRole, tagId: string | null) { return this.raw.setOwnTagRole(role, tagId) }
  getTagExtends(tagId: string) { return this.raw.getTagExtends(tagId) }
  // Recorded by `recordSetTagExtends`, which has the receipt.
  setTagExtends(tagId: string, parents: string[]) { return this.raw.setTagExtends(tagId, parents) }
  getInheritedTagFields(tag: string) { return this.raw.getInheritedTagFields(tag) }

  // Tag DELETE is undoable, but not from here: one call removes the tag from
  // every carrier, unbinds every schema property and trashes the tag block,
  // and the inverse is one command per piece. The caller pushes that batch —
  // it has the return value naming what was removed, which is the only place
  // that information still exists. Auto-pushing a single command here would
  // record an operation the store cannot invert.
  deleteTag(tag: string) { return this.raw.deleteTag(tag) }
  // A tag off a selection, one call, recorded as the run of `removeTag`s it
  // made, which the undo puts back in one call (`history-store.ts`). A
  // replay's own calls go to the raw service.
  async removeTagFromBlocks(tag: string, blockIds: string[]) {
    const boxes = await this.raw.removeTagFromBlocks(tag, blockIds)
    blockIds.forEach((blockId, k) => { push({ kind: 'removeTag', blockId, tag, boxes: boxes[k] ?? [] }, blockId) })
    return boxes
  }
  // The undo's own call, unrecorded.
  putTagBackOnBlocks(tag: string, items: TagBackItem[]) { return this.raw.putTagBackOnBlocks(tag, items) }
  // A tag on a selection, one call, recorded as the run of `addTag`s it made:
  // each undone as one `addTag` is, the step whole.
  async addTagToBlocks(tag: string, blockIds: string[]) {
    const tagged = await this.raw.addTagToBlocks(tag, blockIds)
    for (const { blockId, receipt } of tagged) push({ kind: 'addTag', blockId, tag, receipt }, blockId)
    return tagged
  }
  selectionFacts(blockIds: string[]) { return this.raw.selectionFacts(blockIds) }
  // A field set on a selection, one call and one command, held by its receipt.
  async setFieldOnBlocks(request: SetFieldRequest) {
    const receipt = await this.raw.setFieldOnBlocks(request)
    if (receipt.rows.length > 0) push({ kind: 'setFieldOnBlocks', request, receipt }, receipt.rows[0]?.blockId ?? null)
    return receipt
  }
  undoSetFieldOnBlocks(receipt: SetFieldReceipt) { return this.raw.undoSetFieldOnBlocks(receipt) }
  replaceTag(old: string, next: string) { return this.raw.replaceTag(old, next) }
  getInverseRelations(blockId: string, limit: number, withMade?: boolean) { return this.raw.getInverseRelations(blockId, limit, withMade) }
  getMapPins(ids?: readonly string[]) { return this.raw.getMapPins(ids) }
  getRelated(blockId: string) { return this.raw.getRelated(blockId) }
  connectCandidates(from: string, query: string, limit: number) { return this.raw.connectCandidates(from, query, limit) }
  connectTrail(from: string, to: string, dismissed?: ReadonlyArray<readonly string[]>) { return this.raw.connectTrail(from, to, dismissed) }
  getTrail(id: string) { return this.raw.getTrail(id) }
  getKeptTrails(from: string, to: string) { return this.raw.getKeptTrails(from, to) }
  // Keep is a paste of the trail's rows (TQ3): undo takes the trail back, redo
  // puts it back with the same ids.
  async keepTrail(request: KeepTrailRequest) {
    const kept = await this.raw.keepTrail(request)
    push({ kind: 'pasteRows', receipt: kept.pasted.receipt }, kept.trailId)
    return kept
  }
  // Answer again's Keep goes through `recordReplaceTrailPath` (record.ts):
  // the rows Delete took and the paste are one step.
  replaceTrailPath(request: ReplaceTrailPathRequest) { return this.raw.replaceTrailPath(request) }
  clearTemplateMarks(blockIds: string[]) { return this.raw.clearTemplateMarks(blockIds) }
  restoreTemplateMarks(marks: ClearedTemplateMark[]) { return this.raw.restoreTemplateMarks(marks) }
  // Recorded by the caller, which owns the receipt — see `bindTypedFieldRow`
  // in `OutlineItem`'s blur.
  unbindTypedFieldRow(bound: BoundFieldRow) { return this.raw.unbindTypedFieldRow(bound) }
  getTagUsage(tag: string) { return this.raw.getTagUsage(tag) }
  getOrCreateTagBlock(tag: string) { return this.raw.getOrCreateTagBlock(tag) }

  async setBlockKind(blockId: string, kind: BlockKind | null): Promise<void> {
    let before: BlockKind | null = null
    let beforeHeader: string | null = null
    try {
      const prev = await this.raw.getBlock(blockId)
      before = prev.kind
      beforeHeader = prev.codeHeader ?? null
    } catch { /* why: a block that can't be read has no before; the raw call below raises the real error. */ }
    await this.raw.setBlockKind(blockId, kind)
    // What its labels changed, for undo to put back (backlog #1730).
    const receipt = await this.raw.takeRelabelReceipt(blockId)
    // A code block's header goes with its kind (C3), so undo brings it back.
    push(
      { kind: 'setBlockKind', blockId, before, after: kind, labels: receipt ? [receipt] : [], ...(beforeHeader !== null ? { beforeHeader } : {}) },
      blockId,
    )
  }

  // Other names (docs/plans/other-names.md). The labels a typed rename
  // deferred are no undo step of their own: what they changed joins the
  // step that records the text (`attachRelabel`).
  settleLabels(id: string) { return this.raw.settleLabels(id) }
  keepDeviceText(id: string, text: string) { return this.raw.keepDeviceText(id, text) }
  takeRelabelReceipt(id: string) { return this.raw.takeRelabelReceipt(id) }
  restoreLabels(receipt: RelabelReceipt) { return this.raw.restoreLabels(receipt) }
  mayHaveOtherNames(id: string) { return this.raw.mayHaveOtherNames(id) }

  async setOtherNames(id: string, names: string[], renamed: Array<{ from: string; to: string }>): Promise<string[]> {
    let before: string[] = []
    try {
      before = (await this.raw.getBlock(id)).aliases ?? []
    } catch { /* why: a block that can't be read has no before; the raw call below raises the real error. */ }
    const after = await this.raw.setOtherNames(id, names, renamed)
    if (JSON.stringify(before) !== JSON.stringify(after)) push({ kind: 'setOtherNames', blockId: id, before, after, renamed }, id)
    return after
  }

  async makeMainName(id: string, name: string): Promise<NodeNames> {
    const prev = await this.raw.getBlock(id)
    const before: NodeNames = { content: prev.content, names: prev.aliases ?? [] }
    const after = await this.raw.makeMainName(id, name)
    rebaseTextEdit(id, after.content)
    push({ kind: 'restoreNames', blockId: id, before, after }, id)
    return after
  }

  restoreNames(id: string, content: string, names: string[]) { return this.raw.restoreNames(id, content, names) }

  async setCodeHeader(blockId: string, header: string | null): Promise<void> {
    let before: string | null = null
    try {
      before = (await this.raw.getBlock(blockId)).codeHeader ?? null
    } catch { /* why: a block that can't be read has no before; the raw call below raises the real error. */ }
    await this.raw.setCodeHeader(blockId, header)
    push({ kind: 'setCodeHeader', blockId, before, after: header }, blockId)
  }

  /** A clipping (MD2): undo trashes the new quote block and redo restores it, as for `createBlock`. */
  async clipPassage(hostId: string, passage: string, place: string, path: string): Promise<BlockWithPlacement> {
    const result = await this.raw.clipPassage(hostId, passage, place, path)
    pushMade(result, result.block.content)
    return result
  }

  async setSearchQuery(blockId: string, query: SearchQuery): Promise<void> {
    let before: SearchQuery | null = null
    try {
      before = await this.raw.getSearchQuery(blockId)
    } catch { /* why: a block that can't be read has no before; the raw call below raises the real error. */ }
    await this.raw.setSearchQuery(blockId, query)
    push({ kind: 'setSearchQuery', blockId, before, after: query }, blockId)
  }

  getBlockView(blockId: string): Promise<BlockView | null> { return this.raw.getBlockView(blockId) }
  viewFieldIds(blockId: string): Promise<string[]> { return this.raw.viewFieldIds(blockId) }
  fieldsTakingNode(holderId: string, nodeId: string) { return this.raw.fieldsTakingNode(holderId, nodeId) }
  fieldOffers(blockId: string) { return this.raw.fieldOffers(blockId) }
  // Quick capture's row is the window's own: it comes and goes with the
  // window, and no undo there takes it away under the caret (W2).
  fileCapture(draft: CaptureDraft) { return this.raw.fileCapture(draft) }
  async setBlockView(blockId: string, view: BlockView | null): Promise<void> {
    const before = await this.raw.getBlockView(blockId)
    await this.raw.setBlockView(blockId, view)
    push({ kind: 'setBlockView', blockId, before, after: view }, blockId)
  }

  async addPropertyValue(
    field: FieldAddress,
    value: string,
    refBlockId: string | null,
  ): Promise<PropertyValue> {
    const result = await this.raw.addPropertyValue(field, value, refBlockId)
    push({
      kind: 'addPropertyValue',
      valueId: result.id,
      field,
      value,
      refBlockId,
    })
    return result
  }
}

function push(cmd: Command, primaryBlockId: string | null = null) {
  historyStore.run(cmd, primaryBlockId)
}

/** A row the main process made holding `content`, recorded as `createBlock`: undo takes it away and redo brings it back. */
function pushMade(made: BlockWithPlacement, content: string) {
  const { block, placement } = made
  push({
    kind: 'createBlock',
    blockId: block.id,
    placementId: placement.id,
    parentId: placement.parentId,
    position: placement.position,
    content,
    blockType: null,
  }, block.id)
}
