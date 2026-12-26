import type { FieldOffer, RestoredFromTrash, SelectionFacts, SetFieldReceipt, SetFieldRequest, TaggedBlock, TrashRestoreUndo } from '@aleph/shared'
import type { ChildPlace, ChildrenWindowRead, MadeUnder, ClearedTemplateMark, ConvertedToClone, EntriesWindowRead, RemovedValue, RemovedRow, ReboundValue, RebindText, ListWindow, Clipping, MoveFill, OutlineEdit, OutlineEditAnswer, OwnTagRole, InverseRelation, MapPin, KeepTrailRequest, KeptTrail, RelatedBlocks, ReplacedTag, RestoredBlock, ReplaceTrailPathRequest, ReplacedTrailPath, TrailAnswer, TrailRecord, WorkspaceReload, LongWriteProgress, DayRows, WorkspaceOp, UnreadFile, KeptFormula } from '@aleph/shared'
import type {
  CaptureDraft,
  HiddenBlockField,
  NodeVersion,
  OpenedVersion,
  RestoreReceipt,
  ActivityReport,
  CalendarDay,
  FileNode,
  RelabelReceipt,
  RenamedAsset,
  AssetStorageStats,
  TrashedAssets,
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
  AddedTag,
  PropertyValueCount,
  PromotedAdhocKey,
  FieldCandidates,
  AddedTagSlotRow,
  TagContainerKind,
  Block,
  BlockKind,
  BlockProperty,
  FieldAddress,
  BlockReferences,
  BlockTag,
  BlockWithPlacement,
  NodeNames,
  SemanticStatus,
  WorkspaceDevices,
  CalendarPath,
  GraphMembership,
  GraphFound,
  GraphNames,
  GraphOpen,
  GraphPlaces,
  GraphSlots,
  Placement,
  PropertyDefinition,
  PropertyDefinitionPatch,
  TagFieldSettingPatch,
  PropertyValue,
  ReferenceEntry,
  SearchQuery,
  BlockView,
  TagColor,
  NamedTag,
  TagTextBy,
  ClippingsTag,
  TagSchemaProperty,
  TagUsage,
  DeletedTag,
  TagBackItem,
  BoundFieldRow,
  MissingRequiredProp,
  UnlinkedMentions,
  DeletedRendering,
  DissolvedLibraryNode,
  LibraryNodeUsage,
  TaskState,
  SavedAsset,
  CopyRowsRequest,
  CopiedRows,
  PasteRowsRequest,
  PastedRows,
  PasteReceipt,
  DuplicateRowsRequest,
  DateRepeatChange,
} from '@aleph/shared'
import { onTrashChange } from './trash-changes.js'
import * as ipc from '../lib/ipc.js'
import * as selectionIpc from '../lib/selection-ipc.js'
import * as trashIpc from '../lib/trash-ipc.js'
import { fieldOffers } from '../lib/field-offers-ipc.js'
import { getCalendarTags, getDrawnTemplate } from '../lib/calendar-ipc.js'
import { createFieldFormula, readFormulaValues } from '../lib/formula-ipc.js'
import { getTagTextBy, setRowBuilding, setTagTextBy } from '../lib/tag-text-ipc.js'
import { onWorkspaceUnread } from '../lib/workspace-unread.js'
import type { UpdateBlockOpts } from '../lib/ipc.js'
import { labelsWaitAgain } from '../lib/labels-waiting.js'
import { showTextInEditors } from '../lib/show-outside-text.js'
import { announceTagAdded } from './tag-added-signal.js'

/** Tells the views showing `blockId` that `tag` landed, for the tag wave. */
async function announcesTag<T>(call: Promise<T>, blockId: string, tag: string): Promise<T> {
  const result = await call
  announceTagAdded(blockId, tag)
  return result
}

// Interface — hooks program against this, never against ipc.ts directly.
export interface LocalDataService {
  getBlock(id: string): Promise<Block>
  /** Which of `ids` the index holds: a view on a node a reload took moves up its path. */
  existingBlocks(ids: string[]): Promise<string[]>
  /** Link the first of the target's names the row holds, as written. */
  linkUnlinkedMention(sourceBlockId: string, targetBlockId: string): Promise<Block>
  /**
   * `origin`: where a row a paste makes came from (docs/plans/mcp-and-api.md, F6).
   * `after`: the position of the row it goes after, when the window doesn't hold that row's
   * next sibling: the main process then picks the key between the two (backlog #1945).
   * `before`: the same for the row it goes before, when the window holds no previous sibling.
   */
  createBlock(
    content: string,
    blockType: string | null,
    parentId: string | null,
    position: string,
    opts?: { origin?: string; after?: string; before?: string },
  ): Promise<BlockWithPlacement>
  /** A row's text written (`UpdateBlockOpts`). */
  updateBlock(id: string, content: string, blockType: string | null, opts?: UpdateBlockOpts): Promise<Block>
  /** The edit of `id`'s text ended: the labels its typing deferred follow. Returns what changed. */
  settleLabels(id: string): Promise<RelabelReceipt | null>
  /**
   * Another device's text for a row, kept beside it as a copy: it came while
   * the row was being typed in, and the typing stands (EA13b,
   * docs/plans/ea13-devices-in-sync.md, §5).
   */
  keepDeviceText(id: string, text: string): Promise<string | null>
  /** What the last write of `id`'s text relabelled, taken once (docs/plans/clones-pills-links.md). */
  takeRelabelReceipt(id: string): Promise<RelabelReceipt | null>
  /** Put back what a rename's relabel changed. */
  restoreLabels(receipt: RelabelReceipt): Promise<void>
  /** Whether the block may have other names: not a tag, a field, a day or a block with no place. */
  mayHaveOtherNames(id: string): Promise<boolean>
  /**
   * Set the node's other names; `renamed` pairs a name with what it became,
   * and the labels that said it follow. Returns the names kept.
   */
  setOtherNames(id: string, names: string[], renamed: Array<{ from: string; to: string }>): Promise<string[]>
  /** One of its other names becomes its text, and the text an other name. No label changes. */
  makeMainName(id: string, name: string): Promise<NodeNames>
  /** Its text and other names at once, relabelling nothing: undo of Make main. */
  restoreNames(id: string, content: string, names: string[]): Promise<NodeNames>
  getChildren(parentId: string | null): Promise<BlockWithPlacement[]>
  /** One block's row under `parentId`, as its children list it, without listing them; null if it has no place there. */
  getChildUnder(parentId: string, blockId: string): Promise<BlockWithPlacement | null>
  /** Several parents' children in one round trip, in the order asked. */
  getChildrenOf(parentIds: Array<string | null>): Promise<BlockWithPlacement[][]>
  /** Windows of several nodes' rows, each with its list's length (EA10, docs/plans/ea10-long-lists-by-window.md). */
  readChildrenWindows(reads: ChildrenWindowRead[]): Promise<ListWindow[]>
  /** Each list's count of its rows and its tasks, by its block (EA10). */
  getListCounts(ids: string[]): Promise<Record<string, { children: number; tasks: { done: number; total: number } }>>
  /** Hold the row you're typing in shown under its filtered list, or let it go. */
  holdFilterRow(list: string, row: string | null): Promise<void>
  /** A connection's step undone (as you, `app` null) or redone (as its app). */
  applyConnectionOps(ops: WorkspaceOp[], app: string | null): Promise<string[]>
  /** A filtered list's count of the rows its filter matches, of all its rows. */
  getListFilterCounts(list: string, orphansOnly?: boolean): Promise<{ matched: number; total: number } | null>
  /** Which of `placementIds` sit in the page of `rootId`, rows on screen or not. */
  placementsUnder(rootId: string, placementIds: string[]): Promise<string[]>
  /** How many rows opening `blockIds` shows: their children and field values (the expansion guard). */
  countRowsUnder(blockIds: string[]): Promise<number>
  createPlacement(
    blockId: string,
    parentId: string | null,
    position: string,
    isReference?: boolean,
    placementId?: string,
  ): Promise<Placement>
  /** Bring back on… (backlog #128): the node placed last on that day, the day made if need be; null when it stands there already. */
  placeOnDay(blockId: string, year: number, month: number, day: number): Promise<Placement | null>
  movePlacement(
    placementId: string,
    newParentId: string | null,
    newPosition: string,
    /** Only history replay sets this; see `movePlacement` in the main process. */
    undoingPromotion?: boolean,
    /** Only history replay sets this: undo of a move out of the Library. */
    restoringLibrary?: boolean,
    /** A gesture's move fills a field from the row above; an undo's takes the fill away. */
    fill?: MoveFill,
  ): Promise<Placement>
  /** A row's gesture as the window made it at the key (P4): one transaction, refused whole. */
  applyOutlineEdit(edit: OutlineEdit): Promise<OutlineEditAnswer>
  /** What a row made under each block takes from its tags (P4, read ahead): null where it takes nothing. */
  madeUnder(ids: string[]): Promise<Record<string, MadeUnder | null>>
  childPlaces(parentId: string): Promise<ChildPlace[]>
  /** The lists as they would read after an edit, which the main process rolls back (P4, read ahead). */
  previewOutlineEdit(edit: OutlineEdit, parentIds: Array<string | null>): Promise<BlockWithPlacement[][] | null>
  getBlockReferences(
    blockId: string,
    mentionsLimit: number, mentionsOffset: number,
    clonesLimit: number, clonesOffset: number,
    propertyLimit: number, propertyOffset: number,
    currentParentId: string | null,
  ): Promise<BlockReferences>
  getUnlinkedMentions(blockId: string, limit: number, offset: number): Promise<UnlinkedMentions>
  /** Whether one of `ids` is an unlinked mention of `blockId` now, or the page itself (EA9). */
  mentionsUnlinked(blockId: string, ids: string[]): Promise<boolean>
  convertToClone(
    containerPlacementId: string,
    referencedBlockId: string,
    /** A reference placement unless false; the undo of a wrapper says which the place was. */
    asReference?: boolean,
  ): Promise<ConvertedToClone>
  reifyPlacementToWrapper(placementId: string): Promise<BlockWithPlacement>
  getBlockTags(blockId: string): Promise<BlockTag[]>
  addTag(blockId: string, tag: string): Promise<AddedTag>
  removeTag(blockId: string, tag: string): Promise<TaskBoxChange[]>
  renameTag(oldName: string, newName: string): Promise<void>
  /** Every live tag's colour (docs/plans/tag-colours.md). */
  listTagColors(): Promise<TagColor[]>
  /** The tag a tag's blocks' new children take, or null. */
  getTagChildTag(tagId: string): Promise<NamedTag | null>
  setTagChildTag(tagId: string, childId: string | null): Promise<void>
  /** What builds the text of the rows a tag tags (backlog #31, D1). */
  getTagTextBy(tagId: string): Promise<TagTextBy>
  /** Set a tag's Text; Formula returns the `=THIS` row it wrote under a tag with none. One undo step with it. */
  setTagTextBy(tagId: string, by: TagTextBy): Promise<BlockWithPlacement | null>
  /** Build a row an edit outside Aleph stopped again (D6), or, for that step's undo, stop it with `text` as its own. One undo step. */
  setRowBuilding(blockId: string, on: boolean, text: string | null): Promise<void>
  /** The tag every new clipping takes (Settings › PDFs), or null. */
  getClippingsTag(): Promise<ClippingsTag | null>
  getCalendarTags(): ReturnType<typeof getCalendarTags>
  getDrawnTemplate(nodeId: string): ReturnType<typeof getDrawnTemplate>
  setClippingsTag(tagId: string | null): Promise<void>
  /** One of Aleph's own roles (CLAUDE.md, rule 12) given to a tag alone, or to none. */
  setOwnTagRole(role: OwnTagRole, tagId: string | null): Promise<void>
  /** An event for the activity log. */
  recordActivityEvent(report: ActivityReport): Promise<void>
  /** Settings › Storage › Record activity. */
  getRecordActivity(): Promise<boolean>
  setRecordActivity(on: boolean): Promise<void>
  /** The last `limit` distinct nodes opened, the latest first (the sidebar's Recent). */
  listRecentNodes(limit: number): Promise<BlockWithPlacement[]>
  /** A node's versions, newest first (H2). Always the live workspace's. */
  historyVersions(blockId: string): Promise<NodeVersion[]>
  /** Open the node's page as it was at `commit`, for reading. */
  historyOpen(commit: string, blockId: string): Promise<OpenedVersion | null>
  /** Let the versions open for reading go. */
  historyClose(): Promise<void>
  /** A row was left: what was written in it becomes a version of the history, sent after its last save. */
  historyCut(): Promise<void>
  /** A block as it is today, while a past version is in view; null when gone. */
  historyTodayBlock(id: string): Promise<Block | null>
  /** Restore the node's page from the version in `scope`, inside the page. */
  restoreVersion(scope: string, blockId: string): Promise<RestoreReceipt>
  undoRestoreVersion(receipt: RestoreReceipt): Promise<void>
  redoRestoreVersion(receipt: RestoreReceipt): Promise<void>
  /** The tags of each node among `ids` (null in the trash or gone): what tints a link to it no list's read brought. */
  getLinkTags(ids: string[]): Promise<Record<string, readonly string[] | null>>
  /** Every file node: a block whose whole text is one file link, drawn as its chip where mentioned. */
  listFileNodes(): Promise<FileNode[]>
  /** Every live clipping's id: a link to one ends in a quote mark. */
  listClippingIds(): Promise<string[]>
  /** Every calendar day with its date: what draws a year after a link to a day outside this year. */
  listCalendarDays(): Promise<CalendarDay[]>
  readFormulaValues(ids: string[]): Promise<Record<string, KeptFormula>>
  /** The file node a row holding `path` alone stands for (the oldest other one), or null. */
  fileNodeFor(path: string, exceptId: string): Promise<string | null>
  setTagColor(tagId: string, color: string): Promise<void>
  /** The tags a tag extends and the tags below it (T7). */
  getTagExtends(tagId: string): Promise<TagExtends>
  setTagExtends(tagId: string, parents: string[]): Promise<SetTagExtendsResult>
  getInheritedTagFields(tag: string): Promise<InheritedTagField[]>
  deleteTag(tag: string): Promise<DeletedTag>
  /** A tag off several blocks in one call, each block's answer `removeTag`'s, in order: a tag's delete redone. */
  removeTagFromBlocks(tag: string, blockIds: string[]): Promise<TaskBoxChange[][]>
  /** A tag back on several blocks in one call, as the undo of `removeTag` puts it back on one: a tag's delete undone. */
  putTagBackOnBlocks(tag: string, items: TagBackItem[]): Promise<void>
  /** A tag on every one of several blocks that lacks it, in one call: each tagged block with its receipt. */
  addTagToBlocks(tag: string, blockIds: string[]): Promise<TaggedBlock[]>
  /** The tags and the fields several blocks hold, with the blocks that hold each (the rows' toolbar, #112). */
  selectionFacts(blockIds: string[]): Promise<SelectionFacts>
  /** A field set on every one of several blocks that has it, in one call; the recorded service records it. */
  setFieldOnBlocks(request: SetFieldRequest): Promise<SetFieldReceipt>
  /** The undo of `setFieldOnBlocks`, from its receipt. */
  undoSetFieldOnBlocks(receipt: SetFieldReceipt): Promise<void>
  /** Replace a tag with another: the merge, one write; `recordReplaceTag` records it. */
  replaceTag(old: string, next: string): Promise<ReplacedTag>
  /** The named sections under a block's Properties: who points at it, by the field's name. */
  /** The named sections pointing at a block, each with its first `limit` entries and its total (EA10). */
  /** The named sections pointing at a block; on a place's own page, its Made here first (`withMade`). */
  getInverseRelations(blockId: string, limit: number, withMade?: boolean): Promise<InverseRelation[]>
  /** The Map's pins (docs/plans/map-section.md, part 2): every place, or those a change set named. */
  getMapPins(ids?: readonly string[]): Promise<MapPin[]>
  /** The blocks closest to a page in meaning that nothing ties to it (RB1). */
  getRelated(blockId: string): Promise<RelatedBlocks>
  /** Connect…'s picker: the blocks a question from `from` reaches by what you wrote, for what is typed. */
  connectCandidates(from: string, query: string, limit: number): Promise<BlockWithPlacement[]>
  /** "Connect X to Y": the paths between two blocks, a few that differ (TQ1). */
  connectTrail(from: string, to: string, dismissed?: ReadonlyArray<readonly string[]>): Promise<TrailAnswer>
  keepTrail(request: KeepTrailRequest): Promise<KeptTrail>
  replaceTrailPath(request: ReplaceTrailPathRequest): Promise<ReplacedTrailPath>
  getTrail(id: string): Promise<TrailRecord | null>
  getKeptTrails(from: string, to: string): Promise<TrailRecord[]>
  clearTemplateMarks(blockIds: string[]): Promise<ClearedTemplateMark[]>
  restoreTemplateMarks(marks: ClearedTemplateMark[]): Promise<void>
  unbindTypedFieldRow(bound: BoundFieldRow): Promise<void>
  getTagUsage(tag: string): Promise<TagUsage>
  getOrCreateTagBlock(tag: string): Promise<string>
  searchBlocks(query: string): Promise<BlockWithPlacement[]>
  /** Cmd+F's one list (S3, revised 2026-10-14): the text search and the meaning index, merged. */
  searchAll(query: string, limit: number): Promise<BlockWithPlacement[]>
  semanticStatus(): Promise<SemanticStatus>
  /** The devices that share the workspace (EA13c); null without the document. */
  listDevices(): Promise<WorkspaceDevices | null>
  /** The blocks edited most recently: a node picker's list before anything is typed. */
  recentBlocks(): Promise<BlockWithPlacement[]>
  findPropertyOwner(blockId: string): Promise<string | null>
  trashBlock(blockId: string): Promise<void>
  removePlacement(placementId: string): Promise<void>
  /** Delete one rendering: detach it, or trash the node when it was the last place. */
  deleteRendering(placementId: string): Promise<DeletedRendering>
  /** A selection's Delete in one call. */
  deleteRenderings(placementIds: string[]): Promise<Array<DeletedRendering | null>>
  trashBlocks(blockIds: string[]): Promise<void>
  restoreBlocks(blockIds: string[]): Promise<void>
  /** A row taken away for good, made again as it was: an undo's. */
  restoreRemovedRow(row: RemovedRow): Promise<void>
  /** Delete a top-level Library row everywhere (O7, backlog #1585). */
  dissolveLibraryNode(blockId: string): Promise<DissolvedLibraryNode>
  undissolveLibraryNode(receipt: DissolvedLibraryNode): Promise<void>
  libraryNodeUsage(blockId: string): Promise<LibraryNodeUsage>
  /**
   * Rows on the clipboard (docs/plans/rows-on-the-clipboard.md). A copy or
   * cut as its flavours, synchronously, for the copy event to set.
   */
  copyRows(request: CopyRowsRequest): CopiedRows
  /** The clipboard's rows at the target, in one transaction. Recorded as one step. */
  pasteRows(request: PasteRowsRequest): Promise<PastedRows>
  undoPasteRows(receipt: PasteReceipt): Promise<void>
  redoPasteRows(receipt: PasteReceipt): Promise<PasteReceipt>
  /** Copies of the rows, each sibling run's after it. Recorded as one step. */
  duplicateRows(request: DuplicateRowsRequest): Promise<PastedRows>
  /** A node made from an @-mention: filed in the Library as a link target. */
  createLinkTarget(content: string): Promise<BlockWithPlacement>
  /** The empty source search of a field whose values are nodes, under its definition; null when it has one. */
  createSourceSearch(defId: string): Promise<BlockWithPlacement | null>
  /** The formula of a property set by one, `=` last under its definition (FX4); null when it has one. */
  createFieldFormula(defId: string): Promise<BlockWithPlacement | null>
  pinBlock(blockId: string): Promise<Placement>
  unpinBlock(blockId: string): Promise<void>
  getPinnedBlocks(): Promise<BlockWithPlacement[]>
  restoreBlock(blockId: string): Promise<RestoredBlock>
  /** The undo of a row's making: gone for good, or to the trash when something else holds it (take-away.ts). */
  takeAwayMade(blockId: string): Promise<'taken' | 'trashed'>
  /** The Template rows a block keeps out, back on its record: a tag's undo (docs/plans/template-rows-you-delete.md). */
  restoreTemplateDeclines(blockId: string, sources: readonly string[]): Promise<void>
  /** The Trash view (TV1). Delete for good and Empty are not undoable. */
  /** The Trash's windows, each its entries from its start, newest first, with how many it lists (EA10). */
  readTrashWindows(windows: ReadonlyArray<readonly [number, number]>): Promise<Array<ListWindow<TrashEntry>>>
  /**
   * Hear the index reloaded from a file changed outside Aleph (LR1), once
   * this window has read again what it shows. Returns the unsubscribe.
   */
  onWorkspaceReloaded(callback: (reload: WorkspaceReload) => void): () => void
  /**
   * Hear each write, whoever made it, that trashed, restored or deleted for
   * good: the blocks it names, or null when it names everything. Returns the
   * unsubscribe.
   */
  onTrashChange(callback: (named: ReadonlySet<string> | null) => void): () => void
  /**
   * Hear the files in the folder the load leaves out (EA12a): the ones no
   * window had heard of as this one started, then each new one. Returns the
   * unsubscribe.
   */
  onWorkspaceLeftOut(callback: (files: string[]) => void): () => void
  /** Hear the files and folders the session couldn't read (#1362): the ones no window had heard of as this one started, then each new one. */
  onWorkspaceUnread(callback: (files: UnreadFile[]) => void): () => void
  /**
   * Hear how far a large write of your own has got, and its end (EA15b part
   * 3): every window hears every write. Returns the unsubscribe.
   */
  onLongWrite(callback: (progress: LongWriteProgress) => void): () => void
  /**
   * Cancel the large write `id` (EA15d part 4): true when it takes the
   * cancel, rolls back and ends `cancelled`, its call refused.
   */
  cancelLongWrite(id: number): Promise<boolean>
  /**
   * Restore from the Trash view: one undo step where history records. It
   * puts back the links a Delete everywhere made plain, and returns the row
   * and field a value's entry left (docs/plans/restore-puts-links-back.md).
   */
  restoreFromTrash(blockId: string): Promise<RestoredFromTrash>
  /** The undo of `restoreFromTrash`: the links plain again, the block in the Trash with its records. */
  unrestoreFromTrash(undo: TrashRestoreUndo): Promise<void>
  deleteForGood(ids: string[]): Promise<void>
  emptyTrash(): Promise<void>
  isBlockTrashed(blockId: string): Promise<boolean>
  setBlockNote(id: string, note: string): Promise<string>
  /** Give a block a checkbox, tick or untick it, or take it off with `null` (O8). */
  setTaskState(id: string, state: TaskState | null): Promise<TaskStateChange>
  restoreTaskFields(snapshots: TaskFieldSnapshot[]): Promise<void>
  /** Put back what a repeating tick moved (DT3). */
  undoRepeat(receipt: RepeatReceipt): Promise<void>
  /** A tag's task rows (T9). */
  getTagTask(tagId: string): Promise<TagTaskInfo>
  setTagTask(tagId: string, setting: TagTaskSetting | null): Promise<SetTagTaskResult>
  undoTagTask(tagId: string | null, receipt: SetTagTaskResult): Promise<void>
  /** Windows of lists of entries (a tag's rows, a References section, a named section), each with its length (EA10). */
  readEntriesWindows(reads: EntriesWindowRead[]): Promise<Array<ListWindow<ReferenceEntry>>>
  searchTags(query: string): Promise<string[]>
  getTagsWithProperties(propertyIds: string[]): Promise<string[]>
  /** The fields a block with `tag` has, its inherited ones with them (T7). */
  getTagFieldIds(tag: string): Promise<string[]>
  getTagSchema(tag: string): Promise<TagSchemaProperty[]>
  removeSchemaProperty(tag: string, key: string): Promise<TagSchemaProperty[]>
  addTagProperty(tag: string, propertyId: string): Promise<TagSchemaProperty[]>
  removeTagProperty(tag: string, propertyId: string): Promise<TagSchemaProperty[]>
  updateTagPropertyRequired(tag: string, propertyId: string, required: boolean): Promise<void>
  reorderTagProperties(tag: string, orderedPropertyIds: string[]): Promise<void>
  getMissingRequiredProps(blockId: string, tag: string): Promise<MissingRequiredProp[]>
  getBlockProperties(blockId: string): Promise<BlockProperty[]>
  /** A field given to a node by hand, before its first value (Add property…). */
  getEmptyField(blockId: string, propertyId: string): Promise<BlockProperty | null>
  getPlacementCount(blockId: string): Promise<number>
  getRenderingCount(blockId: string): Promise<number>
  /** Renderings less the Library entry: the places an edit reaches (D3). */
  getPlaceCount(blockId: string): Promise<number>
  getReferenceCount(blockId: string): Promise<number>
  /** Whether a placement renders as a clone (docs/plans/library-home-clones.md, D4). */
  isClonePlacement(placementId: string): Promise<boolean>
  /**
   * The node a link-only row draws as a clone of, its text one link to
   * `target`, saved or being typed; null while the node shows whole nowhere
   * else (docs/plans/exact-clones.md).
   */
  linkRowCloneOf(blockId: string, target: string): Promise<string | null>
  /**
   * Add a value to a field; the first value of an empty tag field creates its row.
   * `id` is the value's own id, where the caller has one to keep: a redo of the add.
   */
  addPropertyValue(field: FieldAddress, value: string, refBlockId: string | null, id?: string): Promise<PropertyValue>
  rebindPropertyValueRef(valueId: string, newRefBlockId: string, label: string, fromTrash?: boolean, text?: RebindText): Promise<ReboundValue>
  /** A Date value as its value string, `before` what it held, or '' for none. One undo step. */
  /**
   * `repeat`, when given, sets the value's repeater (`after`, '' to drop it;
   * DT4), and `before` is the one it had, for the undo.
   */
  setDatePropertyValue(valueId: string, value: string, before: string, repeat?: DateRepeatChange): Promise<void>
  canTick(blockId: string): Promise<boolean>
  /**
   * Answered with the value as it stood, none when it was gone already. With
   * `trashNode`, the user's removal: the node it named to the Trash when it
   * lived only there and held something; without it, only when it held rows.
   */
  removePropertyValue(valueId: string, trashNode?: boolean): Promise<RemovedValue>
  takeValuesBack(valueIds: readonly string[]): Promise<void>
  /** The undo of a removal that put the value's node in the Trash. */
  restoreRemovedValue(field: FieldAddress, value: string, refBlockId: string | null, trashed: string): Promise<PropertyValue>
  /** × on a field: its values go, and a tag field is hidden on this block. */
  hideBlockField(blockId: string, propertyId: string | null, key?: string | null): Promise<HiddenBlockField>
  /** Undo of a hide: the field's rows back, shown again. */
  unhideBlockField(receipt: HiddenBlockField): Promise<void>
  /** "+ field" in the tray: a hidden tag field shows again. */
  showBlockField(blockId: string, propertyId: string): Promise<void>
  reorderPropertyValues(propertyId: string, valueIds: string[]): Promise<void>
  getPropertyValueCounts(propertyId: string): Promise<PropertyValueCount[]>
  /** One block as a row, on its canonical placement; null when gone. */
  getBlockRow(blockId: string): Promise<BlockWithPlacement | null>
  getPropertyValueSuggestions(propertyDefId: string, query: string, excludeBlockId: string | null): Promise<Block[]>
  createPropertyDefinition(name: string, propType: string, multi: boolean): Promise<PropertyDefinition>
  updatePropertyDefinition(id: string, patch: PropertyDefinitionPatch): Promise<PropertyDefinition>
  /** A field's heading and part-of switch for one tag; answers what it set before. */
  setTagFieldSetting(propertyId: string, tag: string, patch: TagFieldSettingPatch): Promise<TagFieldSettingPatch>
  countFieldDefaultFill(propertyId: string): Promise<number>
  fillFieldDefault(propertyId: string): Promise<string[]>
  deletePropertyDefinition(id: string): Promise<void>
  getOptionsContainer(defId: string): Promise<string | null>
  bindTypedFieldRow(blockId: string, defId?: string | null): Promise<BoundFieldRow | null>
  searchFieldCandidates(tag: string, query: string): Promise<FieldCandidates>
  promoteAdhocKey(key: string): Promise<PromotedAdhocKey>
  getBareKeys(): Promise<string[]>
  unpromoteAdhocKey(receipt: PromotedAdhocKey): Promise<void>
  addTagSlotRow(tagBlockId: string, kind: TagContainerKind): Promise<AddedTagSlotRow>
  getPropertyDefinitions(): Promise<PropertyDefinition[]>
  getPropertyDefinition(id: string): Promise<PropertyDefinition>
  getOrCreateToday(): Promise<CalendarPath>
  peekToday(): Promise<CalendarPath | null>
  getOrCreateDate(year: number, month: number, day: number): Promise<CalendarPath>
  /** How full a month's days are, and the calendar's busiest day (v27). */
  getDayRows(year: number, month: number): Promise<DayRows>
  isCalendarBlock(blockId: string): Promise<boolean>
  getBlockAncestors(blockId: string): Promise<string[]>
  getBlockBreadcrumbs(blockId: string): Promise<ipc.BlockBreadcrumbs>
  /** The kept graph's chunks (EA14b), as of the change set the answer names. */
  openGraph(): Promise<GraphOpen>
  /** The ids and labels of the node slots asked. */
  graphNames(slots: readonly number[]): Promise<GraphNames>
  /** The slots of the nodes `ids` name: null for one the graph draws no node for. */
  graphSlots(ids: readonly string[]): Promise<GraphSlots>
  findGraphNodes(query: string): Promise<GraphFound>
  /** Which of `ids` the graph draws, as which node (a tag's block as its tag's). */
  getGraphMembership(ids: readonly string[]): Promise<GraphMembership>
  /** Places the Graph found by slot, as of the change set its copy held: how many were saved. */
  saveGraphPlaces(places: GraphPlaces): Promise<number>
  clearGraphPositions(): Promise<void>
  setBlockKind(blockId: string, kind: BlockKind | null, opts?: { keepLabels?: boolean }): Promise<void>
  /** A code block's header (C3): its language first; null names none. */
  setCodeHeader(blockId: string, header: string | null): Promise<void>
  /**
   * A passage clipped from a PDF (MD2, docs/plans/media-figures.md): a quote
   * block under `hostId`, the row whose PDF was open, in page order among
   * the clippings there; `place` is its `:NOTER_PAGE:` value.
   */
  clipPassage(hostId: string, passage: string, place: string, path: string): Promise<BlockWithPlacement>
  /** The clippings of the PDF at `path`, wherever they are, and the host's from before a clipping carried its PDF (MD2b). */
  listClippings(path: string, hostId: string | null): Promise<Clipping[]>
  getSearchQuery(blockId: string): Promise<SearchQuery | null>
  setSearchQuery(blockId: string, query: SearchQuery): Promise<void>
  /** The definitions of a block's fields that accept a node as a value (FD1). */
  fieldsTakingNode(holderId: string, nodeId: string): Promise<string[]>
  /** The offers of a node's empty properties from the links in its text (backlog #1784). */
  fieldOffers(blockId: string): Promise<FieldOffer[]>
  /** Quick capture's draft, landed at the end of today (W2, docs/plans/capture-draft.md); null for a blank one. */
  fileCapture(draft: CaptureDraft): Promise<BlockWithPlacement | null>
  /** How the list under a block shows (V1, docs/plans/views.md); null clears it. */
  getBlockView(blockId: string): Promise<BlockView | null>
  setBlockView(blockId: string, view: BlockView | null): Promise<void>
  /** The fields View… offers: those that apply to the rows the list shows. */
  viewFieldIds(blockId: string): Promise<string[]>
  executeSearchQuery(blockId: string, query: SearchQuery): Promise<BlockWithPlacement[]>
  /** An attachment's bytes into the workspace folder's assets/ (A1,
   *  docs/plans/attachments.md). The link that names it is an ordinary
   *  text edit, recorded by the editor's own undo path. */
  saveAsset(name: string, bytes: ArrayBuffer): Promise<SavedAsset>
  /** The OS file dialog; each pick is copied into assets/ (A2). */
  pickAttachments(): Promise<SavedAsset[]>
  /** The Storage section's numbers (A3). */
  assetStorageStats(): Promise<AssetStorageStats>
  /** Move every unused attachment to the OS trash; how many went, and each the OS refused (A3). */
  trashUnusedAssets(names: string[]): Promise<TrashedAssets>
  /** Show attachments in the file manager, selected together: the files Clean up couldn't move. */
  revealAssets(relPaths: string[]): Promise<void>
  /** Rename an attachment's file; every link to it follows, in any block. */
  renameAsset(relPath: string, newName: string): Promise<RenamedAsset>
  /** Open an attachment in its OS default app (A2). */
  openAsset(relPath: string): Promise<void>
  /** Show an attachment in the system's file manager (A2). */
  revealAsset(relPath: string): Promise<void>
  /** An image's resized width in this block — a local convenience beside
   *  graph positions, outside history (decided 2026-10-02). Null is the
   *  default. Keyed by block and path: one row can hold several images. */
  getAssetWidth(blockId: string, path: string): Promise<number | null>
  setAssetWidth(blockId: string, path: string, width: number | null): Promise<void>
}

class ElectronLocalDataService implements LocalDataService {
  getBlock(id: string) { return ipc.getBlock(id) }
  existingBlocks(ids: string[]) { return ipc.existingBlocks(ids) }
  saveAsset(name: string, bytes: ArrayBuffer) { return ipc.saveAsset(name, bytes) }
  pickAttachments() { return ipc.pickAttachments() }
  assetStorageStats() { return ipc.assetStorageStats() }
  trashUnusedAssets(names: string[]) { return ipc.trashUnusedAssets(names) }
  revealAssets(relPaths: string[]) { return ipc.revealAssets(relPaths) }
  renameAsset(relPath: string, newName: string) { return ipc.renameAsset(relPath, newName) }
  openAsset(relPath: string) { return ipc.openAsset(relPath) }
  revealAsset(relPath: string) { return ipc.revealAsset(relPath) }
  getAssetWidth(blockId: string, path: string) { return ipc.getAssetWidth(blockId, path) }
  setAssetWidth(blockId: string, path: string, width: number | null) { return ipc.setAssetWidth(blockId, path, width) }
  linkUnlinkedMention(sourceBlockId: string, targetBlockId: string) {
    return ipc.linkUnlinkedMention(sourceBlockId, targetBlockId)
  }
  createBlock(content: string, blockType: string | null, parentId: string | null, position: string, opts?: { origin?: string; after?: string; before?: string }) {
    return ipc.createBlock(content, blockType, parentId, position, opts)
  }
  createLinkTarget(content: string) { return ipc.createLinkTarget(content) }
  createSourceSearch(defId: string) { return ipc.createSourceSearch(defId) }
  createFieldFormula(defId: string) { return createFieldFormula(defId) }
  updateBlock(id: string, content: string, blockType: string | null, opts?: UpdateBlockOpts) {
    return ipc.updateBlock(id, content, blockType, opts)
  }
  getChildren(parentId: string | null) { return ipc.getChildren(parentId) }
  getChildUnder(parentId: string, blockId: string) { return ipc.getChildUnder(parentId, blockId) }
  getChildrenOf(parentIds: Array<string | null>) { return ipc.getChildrenOf(parentIds) }
  readChildrenWindows(reads: ChildrenWindowRead[]) { return ipc.readChildrenWindows(reads) }
  getListCounts(ids: string[]) { return ipc.getListCounts(ids) }
  holdFilterRow(list: string, row: string | null) { return ipc.holdFilterRow(list, row) }
  applyConnectionOps(ops: WorkspaceOp[], app: string | null) { return ipc.applyConnectionOps(ops, app) }
  getListFilterCounts(list: string, orphansOnly = false) { return ipc.getListFilterCounts(list, orphansOnly) }
  placementsUnder(rootId: string, placementIds: string[]) { return ipc.placementsUnder(rootId, placementIds) }
  countRowsUnder(blockIds: string[]) { return ipc.countRowsUnder(blockIds) }
  createPlacement(blockId: string, parentId: string | null, position: string, isReference?: boolean, placementId?: string) {
    return ipc.createPlacement(blockId, parentId, position, isReference, placementId)
  }
  placeOnDay(blockId: string, year: number, month: number, day: number) { return ipc.placeOnDay(blockId, year, month, day) }
  movePlacement(
    placementId: string,
    newParentId: string | null,
    newPosition: string,
    undoingPromotion?: boolean,
    restoringLibrary?: boolean,
    fill?: MoveFill,
  ) {
    return ipc.movePlacement(placementId, newParentId, newPosition, undoingPromotion, restoringLibrary, fill)
  }
  applyOutlineEdit(edit: OutlineEdit) { return ipc.applyOutlineEdit(edit) }
  madeUnder(ids: string[]) { return ipc.madeUnder(ids) }
  childPlaces(parentId: string) { return ipc.childPlaces(parentId) }
  previewOutlineEdit(edit: OutlineEdit, parentIds: Array<string | null>) { return ipc.previewOutlineEdit(edit, parentIds) }
  getBlockReferences(
    blockId: string,
    mentionsLimit: number, mentionsOffset: number,
    clonesLimit: number, clonesOffset: number,
    propertyLimit: number, propertyOffset: number,
    currentParentId: string | null,
  ) {
    return ipc.getBlockReferences(blockId, mentionsLimit, mentionsOffset, clonesLimit, clonesOffset, propertyLimit, propertyOffset, currentParentId)
  }
  getUnlinkedMentions(blockId: string, limit: number, offset: number) {
    return ipc.getUnlinkedMentions(blockId, limit, offset)
  }
  mentionsUnlinked(blockId: string, ids: string[]) {
    return ipc.mentionsUnlinked(blockId, ids)
  }
  convertToClone(containerPlacementId: string, referencedBlockId: string, asReference?: boolean) {
    return ipc.convertToClone(containerPlacementId, referencedBlockId, asReference)
  }
  reifyPlacementToWrapper(placementId: string) {
    return ipc.reifyPlacementToWrapper(placementId)
  }
  getBlockTags(blockId: string) { return ipc.getBlockTags(blockId) }
  addTag(blockId: string, tag: string) { return announcesTag(ipc.addTag(blockId, tag), blockId, tag) }
  removeTag(blockId: string, tag: string) { return ipc.removeTag(blockId, tag) }
  renameTag(oldName: string, newName: string) { return ipc.renameTag(oldName, newName) }
  listTagColors() { return ipc.listTagColors() }
  getLinkTags(ids: string[]) { return ipc.getLinkTags(ids) }
  listFileNodes() { return ipc.listFileNodes() }
  listClippingIds() { return ipc.listClippingIds() }
  listCalendarDays() { return ipc.listCalendarDays() }
  readFormulaValues(ids: string[]) { return readFormulaValues(ids) }
  fileNodeFor(path: string, exceptId: string) { return ipc.fileNodeFor(path, exceptId) }
  setTagColor(tagId: string, color: string) { return ipc.setTagColor(tagId, color) }
  getTagChildTag(tagId: string) { return ipc.getTagChildTag(tagId) }
  setTagChildTag(tagId: string, childId: string | null) { return ipc.setTagChildTag(tagId, childId) }
  getTagTextBy(tagId: string) { return getTagTextBy(tagId) }
  setTagTextBy(tagId: string, by: TagTextBy) { return setTagTextBy(tagId, by) }
  setRowBuilding(blockId: string, on: boolean, text: string | null) { return setRowBuilding(blockId, on, text) }
  getClippingsTag() { return ipc.getClippingsTag() }
  getCalendarTags() { return getCalendarTags() }
  getDrawnTemplate(nodeId: string) { return getDrawnTemplate(nodeId) }
  setClippingsTag(tagId: string | null) { return ipc.setClippingsTag(tagId) }
  setOwnTagRole(role: OwnTagRole, tagId: string | null) { return ipc.setOwnTagRole(role, tagId) }
  recordActivityEvent(report: ActivityReport) { return ipc.recordActivityEvent(report) }
  getRecordActivity() { return ipc.getRecordActivity() }
  setRecordActivity(on: boolean) { return ipc.setRecordActivity(on) }
  listRecentNodes(limit: number) { return ipc.listRecentNodes(limit) }
  historyVersions(blockId: string) { return ipc.historyVersions(blockId) }
  historyOpen(commit: string, blockId: string) { return ipc.historyOpen(commit, blockId) }
  historyClose() { return ipc.historyClose() }
  historyCut() { return ipc.historyCut() }
  historyTodayBlock(id: string) { return ipc.historyTodayBlock(id) }
  restoreVersion(scope: string, blockId: string) { return ipc.historyRestore(scope, blockId) }
  undoRestoreVersion(receipt: RestoreReceipt) { return ipc.historyUndoRestore(receipt) }
  redoRestoreVersion(receipt: RestoreReceipt) { return ipc.historyRedoRestore(receipt) }
  getTagExtends(tagId: string) { return ipc.getTagExtends(tagId) }
  setTagExtends(tagId: string, parents: string[]) { return ipc.setTagExtends(tagId, parents) }
  getInheritedTagFields(tag: string) { return ipc.getInheritedTagFields(tag) }
  deleteTag(tag: string) { return ipc.deleteTag(tag) }
  removeTagFromBlocks(tag: string, blockIds: string[]) { return ipc.removeTagFromBlocks(tag, blockIds) }
  putTagBackOnBlocks(tag: string, items: TagBackItem[]) { return ipc.putTagBackOnBlocks(tag, items) }
  async addTagToBlocks(tag: string, blockIds: string[]) {
    const tagged = await selectionIpc.addTagToBlocks(tag, blockIds)
    for (const { blockId } of tagged) announceTagAdded(blockId, tag)
    return tagged
  }
  selectionFacts(blockIds: string[]) { return selectionIpc.selectionFacts(blockIds) }
  setFieldOnBlocks(request: SetFieldRequest) { return selectionIpc.setFieldOnBlocks(request) }
  undoSetFieldOnBlocks(receipt: SetFieldReceipt) { return selectionIpc.undoSetFieldOnBlocks(receipt) }
  replaceTag(old: string, next: string) { return ipc.replaceTag(old, next) }
  getInverseRelations(blockId: string, limit: number, withMade?: boolean) { return ipc.getInverseRelations(blockId, limit, withMade) }
  getMapPins(ids?: readonly string[]) { return ipc.getMapPins(ids) }
  getRelated(blockId: string) { return ipc.getRelated(blockId) }
  connectCandidates(from: string, query: string, limit: number) { return ipc.connectCandidates(from, query, limit) }
  connectTrail(from: string, to: string, dismissed?: ReadonlyArray<readonly string[]>) { return ipc.connectTrail(from, to, dismissed) }
  keepTrail(request: KeepTrailRequest) { return ipc.keepTrail(request) }
  replaceTrailPath(request: ReplaceTrailPathRequest) { return ipc.replaceTrailPath(request) }
  getTrail(id: string) { return ipc.getTrail(id) }
  getKeptTrails(from: string, to: string) { return ipc.getKeptTrails(from, to) }
  clearTemplateMarks(blockIds: string[]) { return ipc.clearTemplateMarks(blockIds) }
  restoreTemplateMarks(marks: ClearedTemplateMark[]) { return ipc.restoreTemplateMarks(marks) }
  unbindTypedFieldRow(bound: BoundFieldRow) { return ipc.unbindTypedFieldRow(bound) }
  getTagUsage(tag: string) { return ipc.getTagUsage(tag) }
  getOrCreateTagBlock(tag: string) { return ipc.getOrCreateTagBlock(tag) }
  searchBlocks(query: string) { return ipc.searchBlocks(query) }
  searchAll(query: string, limit: number) { return ipc.searchAll(query, limit) }
  semanticStatus() { return ipc.semanticStatus() }
  listDevices() { return ipc.listDevices() }
  recentBlocks() { return ipc.recentBlocks() }
  findPropertyOwner(blockId: string) { return ipc.findPropertyOwner(blockId) }
  trashBlock(blockId: string) { return ipc.trashBlock(blockId) }
  removePlacement(placementId: string) { return ipc.removePlacement(placementId) }
  deleteRendering(placementId: string) { return ipc.deleteRendering(placementId) }
  deleteRenderings(placementIds: string[]) { return ipc.deleteRenderings(placementIds) }
  trashBlocks(blockIds: string[]) { return ipc.trashBlocks(blockIds) }
  restoreBlocks(blockIds: string[]) { return ipc.restoreBlocks(blockIds) }
  restoreRemovedRow(row: RemovedRow) { return ipc.restoreRemovedRow(row) }
  dissolveLibraryNode(blockId: string) { return ipc.dissolveLibraryNode(blockId) }
  undissolveLibraryNode(receipt: DissolvedLibraryNode) { return ipc.undissolveLibraryNode(receipt) }
  copyRows(request: CopyRowsRequest) { return ipc.copyRowsSync(request) }
  pasteRows(request: PasteRowsRequest) { return ipc.pasteRows(request) }
  undoPasteRows(receipt: PasteReceipt) { return ipc.undoPasteRows(receipt) }
  redoPasteRows(receipt: PasteReceipt) { return ipc.redoPasteRows(receipt) }
  duplicateRows(request: DuplicateRowsRequest) { return ipc.duplicateRows(request) }
  libraryNodeUsage(blockId: string) { return ipc.libraryNodeUsage(blockId) }
  pinBlock(blockId: string) { return ipc.pinBlock(blockId) }
  unpinBlock(blockId: string) { return ipc.unpinBlock(blockId) }
  getPinnedBlocks() { return ipc.getPinnedBlocks() }
  restoreBlock(blockId: string) { return ipc.restoreBlock(blockId) }
  takeAwayMade(blockId: string) { return ipc.takeAwayMade(blockId) }
  restoreTemplateDeclines(blockId: string, sources: readonly string[]) { return ipc.restoreTemplateDeclines(blockId, sources) }
  readTrashWindows(windows: ReadonlyArray<readonly [number, number]>) { return ipc.readTrashWindows(windows) }
  onWorkspaceReloaded(callback: (reload: WorkspaceReload) => void) {
    reloadListeners.add(callback)
    return () => { reloadListeners.delete(callback) }
  }
  onTrashChange(callback: (named: ReadonlySet<string> | null) => void) { return onTrashChange(callback) }
  onWorkspaceLeftOut(callback: (files: string[]) => void) { return ipc.onWorkspaceLeftOut(callback) }
  onWorkspaceUnread(callback: (files: UnreadFile[]) => void) { return onWorkspaceUnread(callback) }
  onLongWrite(callback: (progress: LongWriteProgress) => void) { return ipc.onLongWrite(callback) }
  cancelLongWrite(id: number) { return ipc.cancelLongWrite(id) }
  restoreFromTrash(blockId: string) { return trashIpc.restoreFromTrash(blockId) }
  unrestoreFromTrash(undo: TrashRestoreUndo) { return trashIpc.unrestoreFromTrash(undo) }
  deleteForGood(ids: string[]) { return ipc.deleteForGood(ids) }
  emptyTrash() { return ipc.emptyTrash() }
  isBlockTrashed(blockId: string) { return ipc.isBlockTrashed(blockId) }
  setBlockNote(id: string, note: string) { return ipc.setBlockNote(id, note) }
  setTaskState(id: string, state: TaskState | null) { return ipc.setTaskState(id, state) }
  restoreTaskFields(snapshots: TaskFieldSnapshot[]) { return ipc.restoreTaskFields(snapshots) }
  undoRepeat(receipt: RepeatReceipt) { return ipc.undoRepeat(receipt) }
  getTagTask(tagId: string) { return ipc.getTagTask(tagId) }
  setTagTask(tagId: string, setting: TagTaskSetting | null) { return ipc.setTagTask(tagId, setting) }
  undoTagTask(tagId: string | null, receipt: SetTagTaskResult) { return ipc.undoTagTask(tagId, receipt) }
  readEntriesWindows(reads: EntriesWindowRead[]) { return ipc.readEntriesWindows(reads) }
  searchTags(query: string) { return ipc.searchTags(query) }
  getTagsWithProperties(propertyIds: string[]) { return ipc.getTagsWithProperties(propertyIds) }
  getTagFieldIds(tag: string) { return ipc.getTagFieldIds(tag) }
  getTagSchema(tag: string) { return ipc.getTagSchema(tag) }
  removeSchemaProperty(tag: string, key: string) { return ipc.removeSchemaProperty(tag, key) }
  addTagProperty(tag: string, propertyId: string) { return ipc.addTagProperty(tag, propertyId) }
  removeTagProperty(tag: string, propertyId: string) { return ipc.removeTagProperty(tag, propertyId) }
  updateTagPropertyRequired(tag: string, propertyId: string, required: boolean) { return ipc.updateTagPropertyRequired(tag, propertyId, required) }
  reorderTagProperties(tag: string, orderedPropertyIds: string[]) { return ipc.reorderTagProperties(tag, orderedPropertyIds) }
  getMissingRequiredProps(blockId: string, tag: string) { return ipc.getMissingRequiredProps(blockId, tag) }
  getBlockProperties(blockId: string) { return ipc.getBlockProperties(blockId) }
  getEmptyField(blockId: string, propertyId: string) { return ipc.getEmptyField(blockId, propertyId) }
  getPlacementCount(blockId: string) { return ipc.getPlacementCount(blockId) }
  getRenderingCount(blockId: string) { return ipc.getRenderingCount(blockId) }
  getPlaceCount(blockId: string) { return ipc.getPlaceCount(blockId) }
  isClonePlacement(placementId: string) { return ipc.isClonePlacement(placementId) }
  linkRowCloneOf(blockId: string, target: string) { return ipc.linkRowCloneOf(blockId, target) }
  getReferenceCount(blockId: string) { return ipc.getReferenceCount(blockId) }
  addPropertyValue(field: FieldAddress, value: string, refBlockId: string | null, id?: string) {
    return ipc.addPropertyValue(field, value, refBlockId, id)
  }
  rebindPropertyValueRef(valueId: string, newRefBlockId: string, label: string, fromTrash?: boolean, text?: RebindText) {
    return ipc.rebindPropertyValueRef(valueId, newRefBlockId, label, fromTrash, text)
  }
  setDatePropertyValue(valueId: string, value: string, _before: string, repeat?: DateRepeatChange) {
    return ipc.setDatePropertyValue(valueId, value, repeat?.after)
  }
  canTick(blockId: string) {
    return ipc.canTick(blockId)
  }
  removePropertyValue(valueId: string, trashNode?: boolean) { return ipc.removePropertyValue(valueId, trashNode) }
  takeValuesBack(valueIds: readonly string[]) { return trashIpc.takeValuesBack(valueIds) }
  restoreRemovedValue(field: FieldAddress, value: string, refBlockId: string | null, trashed: string) { return ipc.restoreRemovedValue(field, value, refBlockId, trashed) }
  hideBlockField(blockId: string, propertyId: string | null, key: string | null = null) { return ipc.hideBlockField(blockId, propertyId, key) }
  unhideBlockField(receipt: HiddenBlockField) { return ipc.unhideBlockField(receipt) }
  showBlockField(blockId: string, propertyId: string) { return ipc.showBlockField(blockId, propertyId) }
  reorderPropertyValues(propertyId: string, valueIds: string[]) {
    return ipc.reorderPropertyValues(propertyId, valueIds)
  }
  getPropertyValueCounts(propertyId: string) { return ipc.getPropertyValueCounts(propertyId) }
  getBlockRow(blockId: string) { return ipc.getBlockRow(blockId) }
  getPropertyValueSuggestions(propertyDefId: string, query: string, excludeBlockId: string | null) {
    return ipc.getPropertyValueSuggestions(propertyDefId, query, excludeBlockId)
  }
  createPropertyDefinition(name: string, propType: string, multi: boolean) {
    return ipc.createPropertyDefinition(name, propType, multi)
  }
  setTagFieldSetting(propertyId: string, tag: string, patch: TagFieldSettingPatch) {
    return ipc.setTagFieldSetting(propertyId, tag, patch)
  }
  updatePropertyDefinition(id: string, patch: PropertyDefinitionPatch) {
    return ipc.updatePropertyDefinition(id, patch)
  }
  countFieldDefaultFill(propertyId: string) { return ipc.countFieldDefaultFill(propertyId) }
  fillFieldDefault(propertyId: string) { return ipc.fillFieldDefault(propertyId) }
  deletePropertyDefinition(id: string) { return ipc.deletePropertyDefinition(id) }
  getOptionsContainer(defId: string) { return ipc.getOptionsContainer(defId) }
  bindTypedFieldRow(blockId: string, defId?: string | null) { return ipc.bindTypedFieldRow(blockId, defId) }
  searchFieldCandidates(tag: string, query: string) { return ipc.searchFieldCandidates(tag, query) }
  promoteAdhocKey(key: string) { return ipc.promoteAdhocKey(key) }
  getBareKeys() { return ipc.getBareKeys() }
  unpromoteAdhocKey(receipt: PromotedAdhocKey) { return ipc.unpromoteAdhocKey(receipt) }
  addTagSlotRow(tagBlockId: string, kind: TagContainerKind) { return ipc.addTagSlotRow(tagBlockId, kind) }
  // Promoting a row to Fields binds its children, which can mint definitions.
  getPropertyDefinitions() { return ipc.getPropertyDefinitions() }
  getPropertyDefinition(id: string) { return ipc.getPropertyDefinition(id) }
  getOrCreateToday() { return ipc.getOrCreateToday() }
  peekToday() { return ipc.peekToday() }
  getOrCreateDate(year: number, month: number, day: number) { return ipc.getOrCreateDate(year, month, day) }
  getDayRows(year: number, month: number) { return ipc.getDayRows(year, month) }
  isCalendarBlock(blockId: string) { return ipc.isCalendarBlock(blockId) }
  getBlockAncestors(blockId: string) { return ipc.getBlockAncestors(blockId) }
  getBlockBreadcrumbs(blockId: string) { return ipc.getBlockBreadcrumbs(blockId) }
  openGraph() { return ipc.openGraph() }
  graphNames(slots: readonly number[]) { return ipc.graphNames(slots) }
  graphSlots(ids: readonly string[]) { return ipc.graphSlots(ids) }
  findGraphNodes(query: string) { return ipc.findGraphNodes(query) }
  getGraphMembership(ids: readonly string[]) { return ipc.getGraphMembership(ids) }
  saveGraphPlaces(places: GraphPlaces) { return ipc.saveGraphPlaces(places) }
  clearGraphPositions() { return ipc.clearGraphPositions() }
  setBlockKind(blockId: string, kind: BlockKind | null, opts?: { keepLabels?: boolean }) { return ipc.setBlockKind(blockId, kind, opts) }
  setCodeHeader(blockId: string, header: string | null) { return ipc.setCodeHeader(blockId, header) }
  clipPassage(hostId: string, passage: string, place: string, path: string) { return ipc.clipPassage(hostId, passage, place, path) }
  listClippings(path: string, hostId: string | null) { return ipc.listClippings(path, hostId) }
  settleLabels(id: string) { return ipc.settleLabels(id) }
  keepDeviceText(id: string, text: string) { return ipc.keepDeviceText(id, text) }
  takeRelabelReceipt(id: string) { return ipc.takeRelabelReceipt(id) }
  async restoreLabels(receipt: RelabelReceipt) {
    await ipc.restoreLabels(receipt)
    // The labels its write took from a typing wait again, for the next edit's end (backlog #1854).
    if (receipt.typedFrom !== undefined) labelsWaitAgain(receipt.blockId)
  }
  mayHaveOtherNames(id: string) { return ipc.mayHaveOtherNames(id) }
  setOtherNames(id: string, names: string[], renamed: Array<{ from: string; to: string }>) {
    return ipc.setOtherNames(id, names, renamed)
  }
  makeMainName(id: string, name: string) { return ipc.makeMainName(id, name) }
  restoreNames(id: string, content: string, names: string[]) { return ipc.restoreNames(id, content, names) }
  getSearchQuery(blockId: string) { return ipc.getSearchQuery(blockId) }
  setSearchQuery(blockId: string, query: SearchQuery) { return ipc.setSearchQuery(blockId, query) }
  fieldsTakingNode(holderId: string, nodeId: string) { return ipc.fieldsTakingNode(holderId, nodeId) }
  fieldOffers(blockId: string) { return fieldOffers(blockId) }
  fileCapture(draft: CaptureDraft) { return ipc.fileCapture(draft) }
  getBlockView(blockId: string) { return ipc.getBlockView(blockId) }
  viewFieldIds(blockId: string) { return ipc.viewFieldIds(blockId) }
  setBlockView(blockId: string, view: BlockView | null) { return ipc.setBlockView(blockId, view) }
  executeSearchQuery(blockId: string, query: SearchQuery) {
    return ipc.executeSearchQuery(blockId, query)
  }
}

// Raw service: speaks directly to the main process. Used by the history
// replay path, by the typing autosave (so each keystroke isn't recorded), and
// by callers that need to bypass history.
export const rawLocalDataService: LocalDataService = new ElectronLocalDataService()

// Recorded service: every mutating call auto-records a typed history command
// for the methods whose inverse is derivable from input + a single read. The
// rest (movePlacement, removePlacement, removePropertyValue,
// reorderPropertyValues, rebindPropertyValueRef, restoreBlock,
// convertToClone) are passthroughs here; callers use the explicit `record*`
// helpers in `./history/record.ts` when they want history. This is the
// default service surface for application code — components and hooks import
// `localDataService` and get history for free.
import { RecordedLocalDataService } from './history/recorded-data-service.js'
import { makingDrawnRows } from './drawn-writes.js'
import { setRawForRecord } from './history/record.js'
import { historyStore } from './history/history-store.js'
import { endTextEditOn } from './history/text-edit-coalesce.js'

export const localDataService: LocalDataService = makingDrawnRows(new RecordedLocalDataService(rawLocalDataService))

// History replay calls the raw backend; a `record*` helper's write makes a drawn row's copy first.
historyStore.setRawService(rawLocalDataService)
setRawForRecord(makingDrawnRows(rawLocalDataService))

/** Who hears a reload once this window has read again (the toast). */
const reloadListeners = new Set<(reload: WorkspaceReload) => void>()

/**
 * The index reloaded from a file changed outside Aleph (LR1,
 * docs/plans/live-reload.md): the window keeps its tabs, caret, scroll and
 * selection, and reads again what the reload's change set names (EA11: what
 * the reload by heading wrote; everything when it built the index again); the
 * editors not being typed in take their new text, and the undo steps that
 * named a changed block are marked, so an undo never reverts an edit made
 * outside.
 */
export function listenForWorkspaceReloads(): void {
  ipc.onWorkspaceReloaded(reload => {
    const changed = new Set(reload.changed)
    endTextEditOn(changed)
    historyStore.forget(reload.changed)
    void showTextInEditors(changed, true, 'file')
    for (const listener of reloadListeners) listener(reload)
  })
}
