// The IPC surface: channel name -> service call.
//
// ROUTING ONLY (rule §2). Every entry destructures the argument object and
// calls one service function. No business logic lives here, exactly as the
// Tauri command wrappers were thin shells over `services/`.
//
// Channel names are the Tauri command names unchanged, so the renderer's call
// sites did not have to move. Arguments arrive as a single object, matching
// Tauri's `invoke(name, { ... })` convention, which is why the wrappers in
// `src/lib/ipc.ts` kept their signatures byte for byte.

import {
  TRAIL_CONFIG,
  checkRegistryArguments,
  registryChecks,
  type ActivityReport,
  type BlockKind,
  type BlockView,
  type CaptureDraft,
  type ClearedTemplateMark,
  type FormulaSlotShape,
  type GraphLineFilter,
  type GraphPlaces,
  type HiddenBlockField,
  type KeepTrailRequest,
  type OwnTagRole,
  type RebindText,
  type RelabelReceipt,
  type RelinkedFromTrash,
  type ReplaceTrailPathRequest,
  type RestoreReceipt,
  type SearchQuery,
  type SetFieldReceipt,
  type SetFieldRequest,
  type TagTextBy,
  type TrashValueFrom,
} from '@aleph/shared'
import { AppError, type Ctx } from '../services/context.js'
import * as blockReads from '../services/block-reads.js'
import * as calendarDates from '../services/calendar-dates.js'
import * as tips from '../services/tips.js'
import * as formulaKept from '../services/formula-kept.js'
import * as formulaLink from '../services/formula-link.js'
import * as formulaCandidates from '../services/formula-candidates.js'
import { formulaFieldAnswer, type FormulaFieldOf } from '../services/formula-field-candidates.js'
import * as tagEdits from '../services/tag-edits.js'
import * as blockEdits from '../services/block-edits.js'
import { assertOrderKey } from '../services/positions.js'
import * as tagSchema from '../services/tag-schema.js'
import * as tagBlocks from '../services/tag-blocks.js'
import * as blockProperties from '../services/block-properties.js'
import { propertyValueSuggestions } from '../services/property-value-suggestions.js'
import * as typedFieldRows from '../services/typed-field-rows.js'
import * as propertyDefinitions from '../services/property-definitions.js'
import * as blockSearch from '../services/block-search.js'
import * as resultRows from '../services/result-rows.js'
import * as mentionLinks from '../services/mention-links.js'
import * as dayRows from '../services/day-rows.js'
import * as takeAway from '../services/take-away.js'
import * as trashRelink from '../services/trash-relink.js'
import * as templateDeclines from '../services/template-declines.js'
import * as devices from '../services/devices.js'
import * as clones from '../services/clones.js'
import { restoreRemovedRow } from '../services/removed-rows.js'
import * as placementEdits from '../services/placement-edits.js'
import { placeOnDay } from '../services/place-on-day.js'
import * as favorites from '../services/favorites.js'
import * as unlinkedMentions from '../services/unlinked-mentions.js'
import * as childRows from '../services/child-rows.js'
import * as completeRows from '../services/complete-rows.js'
import * as breadcrumbs from '../services/breadcrumbs.js'
import * as listWindow from '../services/list-window.js'
import * as listFilter from '../services/list-filter.js'
import * as connectionTools from '../services/connection-tools.js'
import * as places from '../services/places.js'
import * as placePins from '../services/place-pins.js'
import * as entriesWindow from '../services/entries-window.js'
import * as outlineEdit from '../services/outline-edit.js'
import * as search from '../services/search.js'
import * as searchQueries from '../services/search-queries.js'
import * as tagReplace from '../services/tag-replace.js'
import * as related from '../services/related.js'
import * as trailAnswer from '../services/trail-answer.js'
import * as trailCandidates from '../services/trail-candidates.js'
import * as trailKeep from '../services/trail-keep.js'
import * as nodeSources from '../services/node-sources.js'
import * as fieldFormula from '../services/field-formula.js'
import * as graphFind from '../services/graph-find.js'
import * as graphKept from '../services/graph-kept.js'
import * as graphLines from '../services/graph-lines.js'
import { saveGraphPlaces } from '../services/graph-place-saves.js'
import { changeSeq, everythingSeq } from './graph-changed.js'
import * as assetWidths from '../services/asset-widths.js'
import * as trash from '../services/trash.js'
import * as valueRemoval from '../services/value-removal.js'
import * as selectionFields from '../services/selection-fields.js'
import * as trashView from '../services/trash-view.js'
import * as weekReviews from '../services/week-review.js'
import * as tagContainers from '../services/tag-containers.js'
import * as tagColors from '../services/tag-colors.js'
import * as nodeLooks from '../services/node-looks.js'
import * as tagFieldSettings from '../services/tag-field-settings.js'
import * as rowFacts from '../services/row-facts.js'
import * as sentenceTexts from '../services/sentence-texts.js'
import * as tagClippings from '../services/tag-clippings.js'
import * as calendarTags from '../services/calendar-tags.js'
import * as drawnTemplate from '../services/drawn-template.js'
import * as searchHere from '../services/search-here.js'
import * as ownRoles from '../services/own-roles.js'
import * as tagChildren from '../services/tag-children.js'
import * as tagText from '../services/tag-text.js'
import * as assetLinks from '../services/asset-links.js'
import * as tagExtends from '../services/tag-extends.js'
import * as tagTasks from '../services/tag-tasks.js'
import * as adhoc from '../services/adhoc-properties.js'
import * as calendarBlocks from '../services/calendar-blocks.js'
import * as dateValues from '../services/date-values.js'
import * as taskRepeat from '../services/task-repeat.js'
import * as libraryDissolve from '../services/library-dissolve.js'
import { deleteRendering, deleteRenderings } from '../services/delete-rendering.js'
import * as semantic from '../services/semantic-search.js'
import * as globalSearch from '../services/global-search.js'
import * as codeBlocks from '../services/code-blocks.js'
import * as clippings from '../services/clippings.js'
import * as labels from '../services/labels.js'
import * as otherNames from '../services/other-names.js'
import * as pasteRows from '../services/paste-rows.js'
import * as sidebar from '../services/sidebar.js'
import * as views from '../services/views.js'
import * as viewFields from '../services/view-fields.js'
import * as fieldMentions from '../services/field-mentions.js'
import * as fieldOffers from '../services/field-offers.js'
import * as fieldDefaults from '../services/field-defaults.js'
import * as fieldFromParent from '../services/field-from-parent.js'
import * as quickCapture from '../services/quick-capture.js'
import * as nodeHistory from '../history/restore.js'
import * as textCopy from '../services/text-copy.js'

/** Anything the renderer can send. Handlers narrow it themselves. */
type Args = Record<string, never> | Record<string, unknown>

export type Handler = (ctx: Ctx, args: Args) => unknown

/** Read a required argument, failing loudly rather than passing undefined on. */
function a<T>(args: Args, key: string): T {
  return (args as Record<string, unknown>)[key] as T
}

const UNCHECKED: Record<string, Handler> = {
  // --- blocks ---------------------------------------------------------------
  get_block: (c, x) => blockReads.getBlock(c, a(x, 'id')),
  existing_blocks: (c, x) => blockReads.existingBlocks(c, a(x, 'ids')),
  get_placement_count: (c, x) => blockReads.getPlacementCount(c, a(x, 'id')),
  get_rendering_count: (c, x) => blockReads.getRenderingCount(c, a(x, 'id')),
  get_place_count: (c, x) => blockReads.getPlaceCount(c, a(x, 'id')),
  get_reference_count: (c, x) => blockReads.getReferenceCount(c, a(x, 'id')),
  reference_parts: (c, x) => completeRows.referenceParts(c, a(x, 'blockId')),
  is_clone_placement: (c, x) => completeRows.isClonePlacement(c, a(x, 'placementId')),
  link_row_clone_of: (c, x) => completeRows.linkRowCloneOf(c, a(x, 'blockId'), a(x, 'target')),
  link_unlinked_mention: (c, x) => mentionLinks.linkUnlinkedMention(c, a(x, 'sourceBlockId'), a(x, 'targetBlockId')),
  // A row you make (Enter, the + row, a line pasted as text) takes the
  // child tags of the block it is made under (tag-children.ts).
  create_block: (c, x) => {
    // A caller's own position is a key the library reads, or nothing is made (backlog #1982).
    assertOrderKey(a(x, 'position'))
    const origin = a<string | undefined>(x, 'origin')
    const after = a<string | undefined>(x, 'after')
    const before = a<string | undefined>(x, 'before')
    const made = blockEdits.createBlock(c, a(x, 'content'), a(x, 'blockType'), a(x, 'parentId'), a(x, 'position'), {
      ...(origin !== undefined ? { origin } : {}),
      ...(after !== undefined ? { after } : {}),
      ...(before !== undefined ? { before } : {}),
    })
    const took = tagChildren.applyChildTags(c, a<string | null>(x, 'parentId'), made.block.id)
    return took.length === 0 ? made : { ...made, tags: [...(made.tags ?? []), ...took] }
  },
  update_block: (c, x) =>
    blockEdits.updateBlock(c, a(x, 'id'), a(x, 'content'), a(x, 'blockType'), {
      labels: a<'now' | 'later' | 'keep' | undefined>(x, 'labels') ?? 'now',
      // An origin the write sets (F6): present only then, null to clear it.
      ...('origin' in (x as Record<string, unknown>) ? { origin: a<string | null>(x, 'origin') } : {}),
    }),
  settle_labels: (c, x) => labels.settleLabels(c, a(x, 'id')),
  keep_device_text: (c, x) => textCopy.keepOtherDeviceText(c, a(x, 'id'), a(x, 'text')),
  take_relabel_receipt: (c, x) => labels.takeRelabelReceipt(c.db, a(x, 'id')),
  restore_labels: (c, x) => {
    labels.restoreLabels(c, a<RelabelReceipt>(x, 'receipt'))
  },
  may_have_other_names: (c, x) => otherNames.mayHaveOtherNames(c, a(x, 'id')),
  set_other_names: (c, x) => otherNames.setOtherNames(c, a(x, 'id'), a<string[]>(x, 'names'), a<Array<{ from: string; to: string }>>(x, 'renamed')),
  make_main_name: (c, x) => otherNames.makeMainName(c, a(x, 'id'), a(x, 'name')),
  restore_names: (c, x) => otherNames.restoreNames(c, a(x, 'id'), a(x, 'content'), a<string[]>(x, 'names')),
  set_block_note: (c, x) => blockEdits.setBlockNote(c, a(x, 'id'), a(x, 'note')),
  set_task_state: (c, x) => blockEdits.setTaskState(c, a(x, 'id'), a(x, 'state')),
  get_block_tags: (c, x) => tagBlocks.getBlockTags(c, a(x, 'blockId')),
  add_tag: (c, x) => tagEdits.addTag(c, a(x, 'blockId'), a(x, 'tag')),
  remove_tag: (c, x) => tagEdits.removeTag(c, a(x, 'blockId'), a(x, 'tag')),
  rename_tag: (c, x) => {
    tagEdits.renameTag(c, a(x, 'oldName'), a(x, 'newName'))
  },
  delete_tag: (c, x) => tagEdits.deleteTag(c, a(x, 'tag')),
  // A tag's delete redone and undone, a call each (EA15b part 3).
  remove_tag_from_blocks: (c, x) => tagEdits.removeTagFromBlocks(c, a(x, 'tag'), a(x, 'blockIds')),
  add_tag_to_blocks: (c, x) => tagEdits.addTagToBlocks(c, a(x, 'tag'), a(x, 'blockIds')),
  put_tag_back_on_blocks: (c, x) => {
    tagEdits.putTagBackOnBlocks(c, a(x, 'tag'), a(x, 'items'))
  },
  // Replace a tag with another: the merge, one write (docs/plans/tag-deletion.md).
  replace_tag: (c, x) => tagReplace.replaceTag(c, a(x, 'old'), a(x, 'next')),
  clear_template_marks: (c, x) => tagReplace.clearTemplateMarks(c, a<string[]>(x, 'blockIds')),
  restore_template_marks: (c, x) => {
    tagReplace.restoreTemplateMarks(c, a<ClearedTemplateMark[]>(x, 'marks'))
  },
  unbind_typed_field_row: (c, x) => {
    typedFieldRows.unbindTypedFieldRow(c, a(x, 'bound'))
  },
  get_tag_usage: (c, x) => tagEdits.getTagUsage(c, a(x, 'tag')),
  get_or_create_tag_block: (c, x) => tagBlocks.getOrCreateTagBlock(c, a(x, 'tag')),
  list_tag_colors: (c) => tagColors.listTagColors(c),
  get_link_tags: (c, x) => rowFacts.linkTags(c, a(x, 'ids')),
  get_list_counts: (c, x) => rowFacts.listCounts(c, a(x, 'ids')),
  list_file_nodes: (c) => assetLinks.listFileNodes(c),
  list_calendar_days: (c) => calendarBlocks.calendarDays(c),
  // Each id's value as a link to it yields it, a formula's kept (FX2).
  read_formula_values: (c, x) => formulaKept.readFormulaValues(c, a<string[]>(x, 'ids')),
  // The formula a link names, asked as the pointer rests on the link (#1493).
  read_link_formula: (c, x) => formulaLink.readLinkFormula(c, a(x, 'id')),
  // A page of a list formula's items: its nodes' ids, or its plain values (FX6).
  read_formula_items: (c, x) => formulaKept.readFormulaItems(c, a(x, 'id'), a<number>(x, 'from'), a<number>(x, 'count')),
  // The nodes a label names whose text holds a formula, with its values (#1641).
  read_sentences: (c, x) => sentenceTexts.readSentences(c, a<string[]>(x, 'ids')),
  // The formula picker's nodes, pointing's fits, a highlighted candidate's sum (FX3).
  formula_candidates: (c, x) => formulaCandidates.formulaCandidates(c, a(x, 'self'), a(x, 'query'), a<FormulaSlotShape>(x, 'slot'), x.tags === true),
  formula_fits: (c, x) => formulaCandidates.formulaFits(c, a(x, 'self'), a<FormulaSlotShape>(x, 'slot'), a<string[]>(x, 'ids')),
  formula_preview: (c, x) => formulaCandidates.formulaPreview(c, a(x, 'self'), a(x, 'body'), a<boolean | undefined>(x, 'inline') === true),
  // The properties a field's brackets offer (FX4).
  formula_fields: (c, x) => formulaFieldAnswer(c, { self: a(x, 'self'), of: a<FormulaFieldOf>(x, 'of'), own: x.own === true, query: a(x, 'query') }),
  file_node_for: (c, x) => assetLinks.fileNodeFor(c, a(x, 'path'), a(x, 'exceptId')),
  set_tag_color: (c, x) => {
    tagColors.setTagColor(c, a(x, 'tagId'), a(x, 'color'))
  },
  // A node's icon and cover (docs/plans/page-icons-and-covers.md).
  list_node_icons: (c) => nodeLooks.listNodeIcons(c.db),
  set_node_icon: (c, x) => {
    nodeLooks.setNodeIcon(c, a(x, 'id'), a<string | null>(x, 'icon'))
  },
  set_node_cover: (c, x) => {
    nodeLooks.setNodeCover(c, a(x, 'id'), a<string | null>(x, 'path'))
  },
  get_cover_position: (c, x) => nodeLooks.getCoverPosition(c, a(x, 'id'), a(x, 'path')),
  set_cover_position: (c, x) => {
    nodeLooks.setCoverPosition(c, a(x, 'id'), a(x, 'path'), a<number | null>(x, 'y'))
  },
  get_clippings_tag: (c) => tagClippings.getClippingsTag(c),
  get_calendar_tags: (c) => calendarTags.getCalendarTags(c.db),
  get_drawn_template: (c, x) => drawnTemplate.drawnTemplateOf(c, a(x, 'nodeId')),
  execute_drawn_search: (c, x) => drawnTemplate.drawnSearchResults(c, a(x, 'sourceId'), a(x, 'under'), a(x, 'day'), a<SearchQuery>(x, 'query')),
  search_day_of: (c, x) => searchHere.searchDayOf(c, a(x, 'blockId')),
  set_clippings_tag: (c, x) => {
    tagClippings.setClippingsTag(c, a<string | null>(x, 'tagId'))
  },
  set_own_tag_role: (c, x) => {
    ownRoles.setOwnTagRole(c, a<OwnTagRole>(x, 'role'), a<string | null>(x, 'tagId'))
  },
  get_tag_child_tag: (c, x) => tagChildren.getTagChildTag(c, a(x, 'tagId')),
  set_tag_child_tag: (c, x) => {
    tagChildren.setTagChildTag(c, a(x, 'tagId'), a<string | null>(x, 'childId'))
  },
  get_tag_text_by: (c, x) => tagText.getTagTextBy(c, a(x, 'tagId')),
  set_tag_text_by: (c, x) => tagText.setTagTextBy(c, a(x, 'tagId'), a<TagTextBy>(x, 'by')),
  built_text_preview: (c, x) => tagText.builtTextPreview(c, a(x, 'row'), a(x, 'content')),
  set_row_building: (c, x) => {
    tagText.setRowBuilding(c, a(x, 'blockId'), a<boolean>(x, 'on'), a<string | null>(x, 'text'))
  },
  child_places: (c, x) => childRows.childPlaces(c, a(x, 'parentId')),
  // What a row made under each block takes from its tags, read ahead for
  // Enter, a paste and a Duplicate at the key (P4): null where it takes nothing.
  made_under: (c, x) => Object.fromEntries(a<string[]>(x, 'ids').map((id) => [id, outlineEdit.madeUnder(c, id)])),
  get_tag_extends: (c, x) => tagExtends.getTagExtends(c, a(x, 'tagId')),
  set_tag_extends: (c, x) => tagExtends.setTagExtends(c, a(x, 'tagId'), a(x, 'parents')),
  get_inherited_tag_fields: (c, x) => tagExtends.getInheritedTagFields(c, a(x, 'tag')),
  get_tag_task: (c, x) => tagTasks.getTagTask(c, a(x, 'tagId')),
  set_tag_task: (c, x) => tagTasks.setTagTask(c, a(x, 'tagId'), a(x, 'setting')),
  undo_tag_task: (c, x) => {
    tagTasks.undoTagTask(c, a(x, 'tagId'), a(x, 'receipt'))
  },
  restore_task_fields: (c, x) => {
    tagTasks.restoreTaskFields(c, a(x, 'snapshots'))
  },
  undo_repeat: (c, x) => {
    taskRepeat.undoRepeat(c, a(x, 'receipt'))
  },
  search_blocks: (c, x) => blockSearch.searchBlocks(c, a(x, 'query')),
  recent_blocks: (c) => blockSearch.recentBlocks(c),
  find_property_owner: (c, x) => blockReads.findPropertyOwner(c, a(x, 'blockId')),
  read_entries_windows: (c, x) => entriesWindow.readEntriesWindowsKept(c, a(x, 'reads')),
  search_tags: (c, x) => tagSchema.searchTags(c, a(x, 'query')),
  get_tags_with_properties: (c, x) => tagSchema.getTagsWithProperties(c, a(x, 'propertyIds')),
  get_tag_field_ids: (c, x) => tagSchema.getTagFieldIds(c, a(x, 'tag')),
  get_tag_schema: (c, x) => tagSchema.getTagSchema(c, a(x, 'tag')),
  remove_schema_property: (c, x) => tagSchema.removeSchemaProperty(c, a(x, 'tag'), a(x, 'key')),
  add_tag_property: (c, x) => tagSchema.addTagProperty(c, a(x, 'tag'), a(x, 'propertyId')),
  remove_tag_property: (c, x) => tagSchema.removeTagProperty(c, a(x, 'tag'), a(x, 'propertyId')),
  update_tag_property_required: (c, x) => {
    tagSchema.updateTagPropertyRequired(c, a(x, 'tag'), a(x, 'propertyId'), a(x, 'required'))
  },
  reorder_tag_properties: (c, x) => {
    tagSchema.reorderTagProperties(c, a(x, 'tag'), a(x, 'orderedPropertyIds'))
  },
  get_missing_required_props: (c, x) => tagSchema.getMissingRequiredProps(c, a(x, 'blockId'), a(x, 'tag')),
  get_block_properties: (c, x) => blockProperties.getBlockProperties(c, a(x, 'blockId')),
  // A field given by hand, before its first value (Add property…, docs/plans/ad-hoc-keys.md).
  get_empty_field: (c, x) => blockProperties.getEmptyField(c, a(x, 'blockId'), a(x, 'propertyId')),
  // The named sections under a block's Properties (inverse relations).
  get_inverse_relations: (c, x) => entriesWindow.readInverseRelationsKept(c, a(x, 'blockId'), a(x, 'limit'), (x as { withMade?: boolean }).withMade === true),
  get_related: (c, x) => related.getRelated(c, a(x, 'blockId')),
  connect_trail: (c, x) => trailAnswer.getTrailAnswer(c, a(x, 'from'), a(x, 'to'), TRAIL_CONFIG.meaning, a<string[][]>(x, 'dismissed')),
  connect_candidates: (c, x) => trailCandidates.connectCandidates(c, a(x, 'from'), a(x, 'query'), a(x, 'limit')),
  keep_trail: (c, x) => trailKeep.keepTrail(c, a<KeepTrailRequest>(x, 'request')),
  replace_trail_path: (c, x) => trailKeep.replaceTrailPath(c, a<ReplaceTrailPathRequest>(x, 'request')),
  get_trail: (c, x) => trailKeep.getTrail(c, a(x, 'id')),
  get_kept_trails: (c, x) => trailKeep.getKeptTrails(c, a(x, 'from'), a(x, 'to')),
  add_property_value: (c, x) => blockProperties.addPropertyValue(c, a(x, 'field'), a(x, 'value'), a(x, 'refBlockId'), a<string | undefined>(x, 'id')),
  set_date_property_value: (c, x) => {
    dateValues.setDatePropertyValue(c, a(x, 'valueId'), a(x, 'value'), a<string | undefined>(x, 'repeat'))
  },
  // Whether a tick can happen on a block, so its Date values offer a repeat (DT4).
  can_tick: (c, x) => tagTasks.canTick(c.db, a(x, 'blockId')),
  rebind_property_value_ref: (c, x) =>
    valueRemoval.rebindValue(
      c,
      a(x, 'valueId'),
      a(x, 'newRefBlockId'),
      a(x, 'label'),
      a<boolean | undefined>(x, 'fromTrash') === true,
      a<RebindText | undefined>(x, 'text') ?? {},
    ),
  // The rows' toolbar over a selection (#112): its tags and fields, and a field set on them.
  selection_facts: (c, x) => selectionFields.selectionFacts(c, a(x, 'blockIds')),
  set_field_on_blocks: (c, x) => selectionFields.setFieldOnBlocks(c, a<SetFieldRequest>(x, 'request')),
  undo_set_field_on_blocks: (c, x) => {
    selectionFields.undoSetFieldOnBlocks(c, a<SetFieldReceipt>(x, 'receipt'))
  },
  remove_property_value: (c, x) => valueRemoval.removeValue(c, a(x, 'valueId'), a<boolean | undefined>(x, 'trashNode') === true),
  take_values_back: (c, x) => {
    valueRemoval.takeValuesBack(c, a<string[]>(x, 'valueIds'))
  },
  restore_removed_value: (c, x) => valueRemoval.restoreRemovedValue(c, a(x, 'field'), a(x, 'value'), a(x, 'refBlockId'), a(x, 'trashed')),
  hide_block_field: (c, x) =>
    valueRemoval.hideBlockField(c, a(x, 'blockId'), a<string | null>(x, 'propertyId'), a<string | null | undefined>(x, 'key') ?? null),
  show_block_field: (c, x) => {
    blockProperties.showBlockField(c, a(x, 'blockId'), a(x, 'propertyId'))
  },
  unhide_block_field: (c, x) => {
    valueRemoval.unhideBlockField(c, a<HiddenBlockField>(x, 'receipt'))
  },
  reorder_property_values: (c, x) => {
    blockProperties.reorderPropertyValues(c, a(x, 'propertyId'), a(x, 'valueIds'))
  },
  get_block_row: (c, x) => resultRows.getBlockRow(c, a(x, 'blockId')),
  get_property_value_counts: (c, x) => search.getPropertyValueCounts(c, a(x, 'propertyId')),
  get_property_value_suggestions: (c, x) => propertyValueSuggestions(c, a(x, 'propertyDefId'), a(x, 'query'), a(x, 'excludeBlockId')),
  create_property_definition: (c, x) => propertyDefinitions.createPropertyDefinition(c, a(x, 'name'), a(x, 'propType'), a(x, 'multi')),
  update_property_definition: (c, x) => propertyDefinitions.updatePropertyDefinition(c, a(x, 'id'), a(x, 'patch')),
  // A field's heading and part-of switch for one tag (docs/plans/inverse-by-tag.md).
  set_tag_field_setting: (c, x) => tagFieldSettings.setTagFieldSetting(c, a(x, 'propertyId'), a(x, 'tag'), a(x, 'patch')),
  // A default set on a field in use offers to fill the empty fields of the
  // blocks already tagged (TASKS.md, your answer of 2026-10-13).
  count_field_default_fill: (c, x) => fieldDefaults.countFieldDefaultFill(c, a(x, 'propertyId')),
  fill_field_default: (c, x) => fieldDefaults.fillFieldDefault(c, a(x, 'propertyId')),
  delete_property_definition: (c, x) => {
    propertyDefinitions.deletePropertyDefinition(c, a(x, 'id'))
  },
  get_options_container: (c, x) => propertyDefinitions.getOptionsContainer(c, a(x, 'defId')),
  bind_typed_field_row: (c, x) => typedFieldRows.bindTypedFieldRow(c, a(x, 'blockId'), x['defId'] as string | null | undefined),
  promote_adhoc_key: (c, x) => adhoc.promoteAdhocKey(c, a(x, 'key')),
  get_bare_keys: (c) => adhoc.bareKeys(c),
  unpromote_adhoc_key: (c, x) => {
    adhoc.unpromoteAdhocKey(c, a(x, 'receipt'))
  },
  search_field_candidates: (c, x) => typedFieldRows.searchFieldCandidates(c, a(x, 'tag'), a(x, 'query')),
  add_tag_slot_row: (c, x) => tagContainers.addTagSlotRow(c, a(x, 'tagBlockId'), a(x, 'kind')),
  get_property_definitions: (c) => propertyDefinitions.getPropertyDefinitions(c),
  get_property_definition: (c, x) => propertyDefinitions.getPropertyDefinition(c, a(x, 'id')),
  get_or_create_today: (c) => calendarDates.getOrCreateToday(c),
  // The first workspace's tips again, from Settings (#72): Org text the window pastes.
  tips_text: (c, x) => tips.tipsText(c, a(x, 'title')),
  peek_today: (c) => calendarDates.peekToday(c),
  get_or_create_date: (c, x) => calendarDates.getOrCreateDate(c, a(x, 'year'), a(x, 'month'), a(x, 'day')),
  get_day_rows: (c, x) => dayRows.getDayRows(c, a(x, 'year'), a(x, 'month')),
  is_calendar_block: (c, x) => calendarBlocks.isCalendarBlock(c.db, a(x, 'blockId')),

  // --- placements -----------------------------------------------------------
  get_children: (c, x) => childRows.getChildren(c, a(x, 'parentId')),
  get_child_under: (c, x) => childRows.getChildUnder(c, a(x, 'parentId'), a(x, 'blockId')),
  get_children_of: (c, x) => childRows.getChildrenOf(c, a(x, 'parentIds')),
  read_children_windows: (c, x) => listWindow.readListWindows(c, a(x, 'reads')),
  hold_filter_row: (c, x) => {
    listFilter.holdFilterRow(c, a(x, 'list'), a(x, 'row'))
  },
  // A connection's step undone or redone (docs/plans/mcp-and-api.md): an
  // undo as you, a redo as its app.
  apply_connection_ops: (c, x) => connectionTools.applyStepOps(c, a(x, 'ops'), a<string | null>(x, 'app')),
  get_list_filter_counts: (c, x) => listFilter.listFilterCounts(c, a(x, 'list'), a<boolean | undefined>(x, 'orphansOnly') === true),
  // Where a node was made (docs/plans/where-made.md).
  get_made_in: (c, x) => places.madeIn(c, a(x, 'id')),
  get_place_chains: (c, x) => places.placeChains(c, a<string[]>(x, 'ids')),
  get_named_places: (c) => places.namedPlaces(c),
  get_place_removal: (c, x) => places.placeRemoval(c, a(x, 'id')),
  // The Map's pins (docs/plans/map-section.md, part 2): all, or those a change set named.
  map_pins: (c, x) => placePins.readPins(c, (x as { ids?: string[] } | undefined)?.ids),
  set_place_quiet: (c, x) => {
    places.setPlaceQuiet(c, a(x, 'id'), a(x, 'quiet'))
  },
  placements_under: (c, x) => childRows.placementsUnder(c, a(x, 'rootId'), a(x, 'placementIds')),
  count_rows_under: (c, x) => childRows.countRowsUnder(c, a(x, 'blockIds')),
  create_placement: (c, x) =>
    placementEdits.createPlacement(c, a(x, 'blockId'), a(x, 'parentId'), a(x, 'position'), {
      isReference: a(x, 'isReference'),
      placementId: a(x, 'placementId'),
    }),
  place_on_day: (c, x) => placeOnDay(c, a(x, 'blockId'), a(x, 'year'), a(x, 'month'), a(x, 'day')),
  // A gesture's move fills a field from the row above, and its undo takes
  // the fill away (docs/plans/field-from-parent.md).
  move_placement: (c, x) =>
    fieldFromParent.moveFilling(
      c,
      a(x, 'placementId'),
      a(x, 'newParentId'),
      a(x, 'newPosition'),
      x['undoingPromotion'] === true,
      x['restoringLibrary'] === true,
      {
        ...(typeof x['fill'] === 'string' ? { fill: x['fill'] } : {}),
        ...(typeof x['unfill'] === 'string' ? { unfill: x['unfill'] } : {}),
      },
    ),
  remove_placement: (c, x) => {
    placementEdits.removePlacement(c, a(x, 'placementId'))
  },
  // A row's gesture as the window made it at the key (P4): one transaction, refused whole.
  apply_outline_edit: (c, x) => outlineEdit.applyOutlineEdit(c, a(x, 'edit')),
  // The lists as they would read after an edit, written and rolled back: read ahead (P4).
  preview_outline_edit: (c, x) => outlineEdit.previewOutlineEdit(c, a(x, 'edit'), a(x, 'parentIds')),
  // The Library files itself (O7): deletes and link targets go through it.
  delete_rendering: (c, x) => deleteRendering(c, a(x, 'placementId')),
  delete_renderings: (c, x) => deleteRenderings(c, a(x, 'placementIds')),
  dissolve_library_node: (c, x) => libraryDissolve.dissolveLibraryNode(c, a(x, 'blockId')),
  undissolve_library_node: (c, x) => {
    libraryDissolve.undissolveLibraryNode(c, a(x, 'receipt'))
  },
  // Rows on the clipboard (docs/plans/rows-on-the-clipboard.md). The copy is
  // the synchronous 'aleph:copy-rows-sync' in ./index.ts.
  paste_rows: (c, x) => pasteRows.pasteRows(c, a(x, 'request')),
  undo_paste_rows: (c, x) => {
    pasteRows.undoPasteRows(c, a(x, 'receipt'))
  },
  redo_paste_rows: (c, x) => pasteRows.redoPasteRows(c, a(x, 'receipt')),
  duplicate_rows: (c, x) => pasteRows.duplicateRows(c, a(x, 'request')),
  library_node_usage: (c, x) => libraryDissolve.libraryNodeUsage(c, a(x, 'blockId')),
  create_link_target: (c, x) => mentionLinks.createLinkTarget(c, a(x, 'content')),
  create_source_search: (c, x) => nodeSources.createSourceSearch(c, a(x, 'defId')),
  create_field_formula: (c, x) => fieldFormula.createFieldFormula(c, a(x, 'defId')),
  get_block_references: (c, x) =>
    entriesWindow.readBlockReferencesKept(
      c,
      a(x, 'blockId'),
      a(x, 'mentionsLimit'),
      a(x, 'mentionsOffset'),
      a(x, 'clonesLimit'),
      a(x, 'clonesOffset'),
      a(x, 'propertyLimit'),
      a(x, 'propertyOffset'),
      a(x, 'currentParentId'),
    ),
  get_unlinked_mentions: (c, x) => entriesWindow.readUnlinkedMentionsKept(c, a(x, 'blockId'), a(x, 'limit'), a(x, 'offset')),
  mentions_unlinked: (c, x) => unlinkedMentions.mentionsUnlinked(c, a(x, 'blockId'), a(x, 'ids')),
  convert_to_clone: (c, x) => clones.convertToClone(c, a(x, 'containerPlacementId'), a(x, 'referencedBlockId'), a(x, 'asReference')),
  reify_placement_to_wrapper: (c, x) => clones.reifyPlacementToWrapper(c, a(x, 'placementId')),
  get_block_ancestors: (c, x) => breadcrumbs.getBlockAncestors(c, a(x, 'blockId')),
  get_block_breadcrumbs: (c, x) => breadcrumbs.getBlockBreadcrumbs(c, a(x, 'blockId')),
  pin_block: (c, x) => favorites.pinBlock(c, a(x, 'blockId')),
  unpin_block: (c, x) => {
    favorites.unpinBlock(c, a(x, 'blockId'))
  },
  get_pinned_blocks: (c) => favorites.getPinnedBlocks(c),

  // --- trash ----------------------------------------------------------------
  trash_block: (c, x) => {
    trash.trashBlock(c, a(x, 'blockId'))
  },
  // From the trash, or made again from what an undo took away (take-away.ts).
  restore_block: (c, x) => takeAway.bringBack(c, a(x, 'blockId')),
  // The Trash view's Restore, which puts back the links a Delete everywhere
  // made plain, and its undo (docs/plans/restore-puts-links-back.md).
  restore_from_trash: (c, x) => trashRelink.restoreFromTrash(c, a(x, 'blockId')),
  unrestore_from_trash: (c, x) => {
    trashRelink.unrestoreFromTrash(c, {
      blockId: a(x, 'blockId'),
      relinked: a<RelinkedFromTrash | null | undefined>(x, 'relinked') ?? null,
      from: a<TrashValueFrom | null | undefined>(x, 'from') ?? null,
    })
  },
  take_away_made: (c, x) => {
    takeAway.beginTaking(c.db)
    return takeAway.takeAwayMade(c, a(x, 'blockId'))
  },
  restore_template_declines: (c, x) => {
    templateDeclines.restoreTemplateDeclines(c, a(x, 'blockId'), a<string[]>(x, 'sources'))
  },
  trash_blocks: (c, x) => {
    trash.trashBlocks(c, a(x, 'blockIds'))
  },
  restore_blocks: (c, x) => {
    trash.restoreBlocks(c, a(x, 'blockIds'))
  },
  restore_removed_row: (c, x) => {
    restoreRemovedRow(c, a(x, 'row'))
  },
  // The Trash view (TV1): what the trash holds, from the index (EA4).
  read_trash_windows: (c, x) => trashView.readTrashWindows(c, a(x, 'windows')),
  delete_for_good: (c, x) => {
    trashView.deleteForGood(c, a(x, 'ids'))
  },
  empty_trash: (c) => {
    trashView.emptyTrash(c)
  },
  is_block_trashed: (c, x) => trash.isBlockTrashed(c, a(x, 'blockId')),

  // --- graph ----------------------------------------------------------------
  open_graph: (c) => graphKept.openGraph(c, changeSeq()),
  graph_names: (c, x) => graphKept.graphNames(c, a<number[]>(x, 'slots')),
  graph_lines: (c, x) => graphLines.graphLines(c, a<number[]>(x, 'slots')),
  graph_lines_whole: (c, x) => graphLines.graphLinesWhole(c, a<GraphLineFilter>(x, 'filter')),
  graph_slots: (c, x) => graphKept.graphSlots(c, a<string[]>(x, 'ids')),
  find_graph_nodes: (c, x) => graphFind.findGraphNodes(c, a(x, 'query')),
  get_graph_membership: (c, x) => graphKept.getGraphMembership(c, a(x, 'ids')),
  save_graph_places: (c, x) => saveGraphPlaces(c, a<GraphPlaces>(x, 'places'), everythingSeq()),
  clear_graph_positions: (c) => {
    graphKept.clearGraphPositions(c)
  },

  // --- attachments (A2, docs/plans/attachments.md) ---------------------------
  get_asset_width: (c, x) => assetWidths.getAssetWidth(c, a(x, 'blockId'), a(x, 'path')),
  set_asset_width: (c, x) => {
    assetWidths.setAssetWidth(c, a(x, 'blockId'), a(x, 'path'), x['width'] as number | null)
  },

  // --- search nodes ---------------------------------------------------------
  set_block_kind: (c, x) => {
    search.setBlockKind(c, a(x, 'blockId'), a<BlockKind | null>(x, 'kind'), { labels: a<'now' | 'keep' | undefined>(x, 'labels') ?? 'now' })
  },
  // --- code blocks (C3) ------------------------------------------------------
  set_code_header: (c, x) => {
    codeBlocks.setCodeHeader(c, a(x, 'blockId'), a<string | null>(x, 'header'))
  },
  // --- clippings from a PDF (MD2) --------------------------------------------
  clip_passage: (c, x) => clippings.clipPassage(c, a(x, 'hostId'), a(x, 'passage'), a(x, 'place'), a(x, 'path')),
  list_clippings: (c, x) => clippings.listClippings(c, a(x, 'path'), a<string | null>(x, 'hostId')),
  list_clipping_ids: (c) => clippings.listClippingIds(c),
  get_search_query: (c, x) => searchQueries.readSearchQuery(c, a(x, 'blockId')),
  set_search_query: (c, x) => {
    searchQueries.setSearchQuery(c, a(x, 'blockId'), a<SearchQuery>(x, 'query'))
  },
  // --- Cmd+F (S3): Matches, then By meaning ----------------------------------
  // Cmd+F's one list: the text search and the meaning index, merged.
  search_all: (c, x) => globalSearch.searchAll(c, a(x, 'query'), a(x, 'limit')),
  semantic_status: (c) => semantic.semanticStatus(c),
  // --- the devices that share the workspace (EA13c) ---------------------------
  list_devices: (c) => devices.listDevices(c),
  execute_search_query: (c, x) => search.readSearchResults(c, a(x, 'blockId'), a<SearchQuery>(x, 'query')),

  // --- a list's view (V1, docs/plans/views.md) --------------------------------
  get_block_view: (c, x) => views.getBlockView(c.db, a(x, 'blockId')),
  set_block_view: (c, x) => {
    views.setBlockView(c, a(x, 'blockId'), a<BlockView | null>(x, 'view'))
  },
  view_field_ids: (c, x) => viewFields.viewFieldIds(c, a(x, 'blockId')),
  view_picture_field_ids: (c, x) => viewFields.viewPictureFieldIds(c, a(x, 'blockId')),

  // --- a mention into a field value (FD1, docs/plans/fields.md) --------------
  fields_taking_node: (c, x) => fieldMentions.fieldsTakingNode(c, a(x, 'holderId'), a(x, 'nodeId')),
  // An empty property filled from the links in its node's text (backlog #1784).
  field_offers: (c, x) => fieldOffers.fieldOffers(c, a(x, 'blockId')),

  // --- quick capture (W2, docs/plans/tabs-and-windows.md) --------------------
  file_capture: (c, x) => quickCapture.fileCapture(c, a<CaptureDraft>(x, 'draft')),

  // --- the activity log -----------------------------------------------------
  record_activity_event: (c, x) => c.activity?.report(a<ActivityReport>(x, 'report')),
  get_record_activity: (c) => c.activity?.isRecording() ?? false,
  set_record_activity: (c, x) => c.activity?.setRecording(a<boolean>(x, 'on')),
  list_recent_nodes: (c, x) => sidebar.recentNodes(c, a<number>(x, 'limit')),

  // --- the weekly review (docs/plans/weekly-review.md) ----------------------
  week_review: (c, x) => weekReviews.weekReview(c, a(x, 'week')),
  week_review_group: (c, x) => weekReviews.weekReviewGroup(c, a(x, 'week'), a(x, 'list'), a(x, 'tag')),

  // --- a node's history (H2, docs/plans/history.md) ---------------------------
  // Always the live workspace's, history open or not (`ipc/index.ts`).
  history_versions: (c, x) => nodeHistory.nodeVersions(c, a(x, 'blockId')),
  history_open: (c, x) => c.versions?.openVersion(a(x, 'commit'), a(x, 'blockId')) ?? null,
  history_close: (c) => c.versions?.closeAll(),
  history_cut: (c) => c.cutVersion?.(),
  // A block as it is today, read while a past version is in view (history_
  // calls answer from the live workspace): a past page's path names an
  // ancestor the version doesn't hold by its name today. Null when gone.
  history_today_block: (c, x) => {
    try {
      return blockReads.getBlock(c, a(x, 'id'))
    } catch {
      // why: a block gone from the workspace since has no path to show today.
      return null
    }
  },
  history_restore: (c, x) => {
    if (c.versions === undefined) throw new Error('No history in this session')
    const version = c.versions.cleanDb(a(x, 'scope'))
    try {
      return nodeHistory.restoreVersion(c, version, a(x, 'blockId'))
    } finally {
      version.close()
    }
  },
  history_undo_restore: (c, x) => {
    nodeHistory.applyRestoreReceipt(c, a<RestoreReceipt>(x, 'receipt'), 'before')
  },
  history_redo_restore: (c, x) => {
    nodeHistory.applyRestoreReceipt(c, a<RestoreReceipt>(x, 'receipt'), 'after')
  },
}

/**
 * The channels the registry dispatches. One that takes a past version's id
 * has its arguments checked first (S5, `@aleph/shared`'s `ipc-arguments.ts`);
 * the rest run as they were written.
 */
export const HANDLERS: Record<string, Handler> = Object.fromEntries(
  Object.entries(UNCHECKED).map(([channel, handler]): [string, Handler] => [
    channel,
    registryChecks(channel)
      ? (ctx, args) => {
          const problem = checkRegistryArguments(channel, args)
          if (problem !== null) throw AppError.invalidInput(problem)
          return handler(ctx, args)
        }
      : handler,
  ]),
)

export const CHANNEL_NAMES = Object.keys(HANDLERS)
