// Which IPC calls are actions, for the activity log.
//
// Every channel the renderer can call is named here, as a read or as a write
// with how to read its block. A write is logged after it returns; a read is
// not, and neither is Aleph's upkeep the renderer asks for after an edit of
// yours (labels settling, a tag child settling, a day or a tag made to open
// it). The upkeep the services run on their own makes no call, so the log
// holds what you did. `activity-channels.test.ts` fails on a channel added or
// renamed in `ipc/registry.ts` and not named here.
//
// The app-level channels in `ipc/index.ts` aren't here: they open
// workspaces, and copy, open and rename files. A file's rename relinks its
// mentions, upkeep that follows the file.

import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { present } from '@aleph/shared'

type Args = Record<string, unknown>

/** What a write acted on, as the log records it. */
export interface ActionTarget {
  /** The node the call acted on. */
  block: string | null
  /** The parent it acted under, where the call names one. */
  parent?: string | null
  /** Nodes the call made. */
  made?: string[]
  /** Whatever else names what changed: a tag, a kind, where a row went. */
  detail?: Record<string, unknown>
}

/** A placement's node and parent, read before the call moves or removes it. */
export interface Placed {
  block: string
  parent: string | null
}

interface WriteChannel {
  /** The argument holding the placement the call acts on. */
  placement?: string
  /**
   * Read before the call: `same` when it would change nothing, and it isn't
   * logged; otherwise what the log adds to its detail, or null.
   */
  compare?: (index: Database, args: Args) => 'same' | Record<string, unknown> | null
  target: (args: Args, result: unknown, placed: Placed | null) => ActionTarget
}

/** Not logged: a read, or upkeep after an edit that was logged itself. */
export const READ = 'read' as const
export const UPKEEP = 'upkeep' as const

export type ChannelUse = typeof READ | typeof UPKEEP | WriteChannel

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

function field(v: unknown, key: string): unknown {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined
}

/** A write on the node named by `key`, with `extra` from the other arguments. */
function on(key: string, extra?: (x: Args) => Record<string, unknown>): WriteChannel {
  return { target: x => ({ block: str(x[key]), ...(extra ? { detail: extra(x) } : {}) }) }
}

/** A write on the placement named by `key`. */
function placed(key: string, extra?: (x: Args) => Record<string, unknown>): WriteChannel {
  return {
    placement: key,
    target: (x, _r, p) => ({ block: p?.block ?? null, parent: p?.parent ?? null, ...(extra ? { detail: extra(x) } : {}) }),
  }
}

/** A write with no single node: what it names goes in the detail. */
function about(extra: (x: Args) => Record<string, unknown>): WriteChannel {
  return { target: x => ({ block: null, detail: extra(x) }) }
}

/** A write that hands back a receipt, an undo's or a redo's: the channel says it all. */
const RECEIPT: WriteChannel = { target: () => ({ block: null }) }

/** Org links with their labels dropped: `[[id:…][Name]]` reads `[[id:…]]`. */
function withoutLabels(text: string): string {
  return text.replace(/\[\[([^\]]+)\]\[[^\]]*\]\]/g, '[[$1]]')
}

/** The nodes a text's `[[id:…]]` links name. */
function linkIds(text: string): Set<string> {
  return new Set([...text.matchAll(/\[\[id:([^\][]*)\]/g)].map(m => present(m[1])))
}

/** A `BlockWithPlacement` the call made. */
function madeRow(result: unknown): ActionTarget {
  const block = str(field(field(result, 'block'), 'id'))
  const parent = str(field(field(result, 'placement'), 'parentId'))
  return { block, parent, made: block === null ? [] : [block] }
}

/** The rows a paste or a duplicate made (`PastedRows`). */
function madeRows(result: unknown): ActionTarget {
  const rows = field(result, 'rows')
  const made = Array.isArray(rows) ? rows.map(r => str(field(r, 'blockId'))).filter((id): id is string => id !== null) : []
  return { block: made[0] ?? null, made }
}

export const CHANNELS: Record<string, ChannelUse> = {
  // --- blocks ---------------------------------------------------------------
  get_block: READ,
  existing_blocks: READ,
  get_placement_count: READ,
  get_rendering_count: READ,
  get_place_count: READ,
  get_reference_count: READ,
  is_clone_placement: READ,
  link_row_clone_of: READ,
  link_unlinked_mention: on('sourceBlockId', x => ({ to: x['targetBlockId'] })),
  // Another device's text kept beside the row you were typing in (EA13b, §5).
  keep_device_text: on('id'),
  create_block: { target: (x, r) => ({ ...madeRow(r), parent: str(x['parentId']) }) },
  // A save of the text a row already holds is no edit: an undo sets the
  // editor's text, and its save follows. A save that changes only its links'
  // labels is marked: mostly a mention following a rename, which the
  // renderer writes back (`useAutoRenamePills`), and now and then a label
  // edited by hand. A save that adds links names the nodes they link
  // (`linked`): a link made, for TR3's rules.
  update_block: {
    ...on('id'),
    compare: (index, x) => {
      const row = statement(index, 'SELECT content, type FROM blocks WHERE id = ?').get(x['id']) as
        | { content: string; type: string | null }
        | undefined
      const content = x['content']
      if (row === undefined || typeof content !== 'string' || row.type !== (x['blockType'] ?? null)) return null
      if (row.content === content) return 'same'
      if (withoutLabels(row.content) === withoutLabels(content)) return { labels: true }
      const before = linkIds(row.content)
      const linked = [...linkIds(content)].filter(id => !before.has(id))
      return linked.length > 0 ? { linked } : null
    },
  },
  settle_labels: UPKEEP,
  take_relabel_receipt: READ,
  restore_labels: RECEIPT,
  may_have_other_names: READ,
  set_other_names: on('id'),
  make_main_name: on('id'),
  restore_names: on('id'),
  set_block_note: on('id'),
  set_task_state: on('id', x => ({ state: x['state'] })),
  get_block_tags: READ,
  add_tag: on('blockId', x => ({ tag: x['tag'] })),
  remove_tag: on('blockId', x => ({ tag: x['tag'] })),
  rename_tag: about(x => ({ tag: x['oldName'], to: x['newName'] })),
  delete_tag: about(x => ({ tag: x['tag'] })),
  remove_tag_from_blocks: about(x => ({ tag: x['tag'], blocks: x['blockIds'] })),
  add_tag_to_blocks: about(x => ({ tag: x['tag'], blocks: x['blockIds'] })),
  put_tag_back_on_blocks: about(x => ({ tag: x['tag'], blocks: Array.isArray(x['items']) ? x['items'].map(i => field(i, 'blockId')) : [] })),
  replace_tag: about(x => ({ tag: x['old'], to: x['next'] })),
  clear_template_marks: RECEIPT,
  restore_template_marks: RECEIPT,
  unbind_typed_field_row: { target: x => ({ block: str(field(x['bound'], 'placeholderId')) }) },
  get_tag_usage: READ,
  get_or_create_tag_block: UPKEEP,
  list_tag_colors: READ,
  get_link_tags: READ,
  list_file_nodes: READ,
  list_clipping_ids: READ,
  list_calendar_days: READ,
  read_formula_values: READ,
  read_formula_items: READ,
  read_link_formula: READ,
  read_sentences: READ,
  formula_candidates: READ,
  formula_fits: READ,
  formula_preview: READ,
  formula_fields: READ,
  file_node_for: READ,
  set_tag_color: on('tagId', x => ({ color: x['color'] })),
  list_node_icons: READ,
  set_node_icon: on('id', x => ({ icon: x['icon'] })),
  set_node_cover: on('id', x => ({ path: x['path'] })),
  get_cover_position: READ,
  set_cover_position: on('id', x => ({ path: x['path'], y: x['y'] ?? null })),
  get_clippings_tag: READ,
  get_calendar_tags: READ,
  get_drawn_template: READ,
  execute_drawn_search: READ,
  search_day_of: READ,
  set_clippings_tag: on('tagId'),
  set_own_tag_role: on('tagId', x => ({ role: x['role'] })),
  get_tag_child_tag: READ,
  made_under: READ,
  child_places: READ,
  set_tag_child_tag: on('tagId'),
  get_tag_text_by: READ,
  built_text_preview: READ,
  set_tag_text_by: on('tagId', x => ({ by: x['by'] })),
  set_row_building: on('blockId', x => ({ on: x['on'] })),
  get_tag_extends: READ,
  set_tag_extends: on('tagId'),
  get_inherited_tag_fields: READ,
  get_tag_task: READ,
  set_tag_task: on('tagId'),
  undo_tag_task: on('tagId'),
  restore_task_fields: RECEIPT,
  undo_repeat: RECEIPT,
  search_blocks: READ,
  recent_blocks: READ,
  find_property_owner: READ,
  read_trash_windows: READ,
  read_entries_windows: READ,
  search_tags: READ,
  get_tags_with_properties: READ,
  get_tag_field_ids: READ,
  get_empty_field: READ,
  get_bare_keys: READ,
  get_tag_schema: READ,
  remove_schema_property: about(x => ({ tag: x['tag'], key: x['key'] })),
  add_tag_property: on('propertyId', x => ({ tag: x['tag'] })),
  remove_tag_property: on('propertyId', x => ({ tag: x['tag'] })),
  update_tag_property_required: on('propertyId', x => ({ tag: x['tag'] })),
  reorder_tag_properties: about(x => ({ tag: x['tag'] })),
  get_missing_required_props: READ,
  get_block_properties: READ,
  selection_facts: READ,
  set_field_on_blocks: about(x => ({ field: field(x['request'], 'propertyId'), blocks: field(x['request'], 'blockIds') })),
  undo_set_field_on_blocks: about(x => ({ field: field(x['receipt'], 'propertyId'), blocks: Array.isArray(field(x['receipt'], 'rows')) ? (field(x['receipt'], 'rows') as unknown[]).map(r => field(r, 'blockId')) : [] })),
  get_inverse_relations: READ,
  get_related: READ,
  connect_trail: READ,
  connect_candidates: READ,
  // Keep (TQ3): the trail it made, on today's day.
  keep_trail: { target: (_x, r) => ({ block: str(field(r, 'trailId')), parent: str(field(r, 'dayId')), made: madeRows(field(r, 'pasted')).made ?? [] }) },
  replace_trail_path: { target: (x, r) => ({ block: str(field(x['request'], 'trailId')), made: madeRows(field(r, 'pasted')).made ?? [] }) },
  get_trail: READ,
  get_kept_trails: READ,
  add_property_value: {
    target: x => ({ block: str(field(x['field'], 'blockId')), detail: { property: field(x['field'], 'propertyId'), ref: x['refBlockId'] ?? null } }),
  },
  rebind_property_value_ref: about(x => ({ value: x['valueId'], ref: x['newRefBlockId'] })),
  set_date_property_value: about(x => ({ value: x['valueId'] })),
  can_tick: READ,
  remove_property_value: about(x => ({ value: x['valueId'] })),
  take_values_back: about(x => ({ values: x['valueIds'] })),
  restore_removed_value: RECEIPT,
  hide_block_field: on('blockId', x => ({ property: x['propertyId'] })),
  show_block_field: on('blockId', x => ({ property: x['propertyId'] })),
  unhide_block_field: RECEIPT,
  // The field's row, which no title names: its id alone.
  reorder_property_values: about(x => ({ field: x['propertyId'] })),
  get_block_row: READ,
  get_property_value_counts: READ,
  get_property_value_suggestions: READ,
  create_property_definition: {
    target: (_x, r) => {
      const id = str(field(r, 'id'))
      return { block: id, made: id === null ? [] : [id] }
    },
  },
  update_property_definition: on('id'),
  set_tag_field_setting: on('propertyId', x => ({ tag: x['tag'] })),
  count_field_default_fill: READ,
  fill_field_default: on('propertyId'),
  delete_property_definition: on('id'),
  get_options_container: READ,
  bind_typed_field_row: on('blockId'),
  promote_adhoc_key: about(x => ({ key: x['key'] })),
  unpromote_adhoc_key: RECEIPT,
  search_field_candidates: READ,
  add_tag_slot_row: {
    target: (x, r) => ({ ...madeRow(field(r, 'row')), detail: { tag: x['tagBlockId'], slot: x['kind'] } }),
  },
  get_property_definitions: READ,
  get_property_definition: READ,
  get_or_create_today: UPKEEP,
  tips_text: UPKEEP, // Settings pastes the first tips again; it makes today's day when none exists
  peek_today: READ,
  get_or_create_date: UPKEEP,
  get_day_rows: READ,
  is_calendar_block: READ,

  // --- placements -----------------------------------------------------------
  get_children: READ,
  get_child_under: READ,
  get_children_of: READ,
  read_children_windows: READ,
  // A row held shown while typed in, and a filtered list's counts: no write.
  hold_filter_row: READ,
  get_list_filter_counts: READ,
  // A connection's write, and its step undone or redone: what it did, and the app.
  // Where a node was made: reads, and a named place's quiet.
  get_made_in: READ,
  map_pins: READ,
  get_place_chains: READ,
  get_named_places: READ,
  get_place_removal: READ,
  set_place_quiet: on('id', (x) => ({ quiet: x['quiet'] })),
  apply_connection_ops: { target: (x) => ({ block: str(x['id']), detail: { app: x['app'] ?? null, tool: x['tool'] ?? (x['app'] === null ? 'undo' : 'redo') } }) },
  get_list_counts: READ,
  placements_under: READ,
  count_rows_under: READ,
  create_placement: { target: x => ({ block: str(x['blockId']), parent: str(x['parentId']) }) },
  place_on_day: { target: x => ({ block: str(x['blockId']), detail: { day: `${String(x['year'])}-${String(x['month'])}-${String(x['day'])}` } }) },
  move_placement: placed('placementId', x => ({ to: x['newParentId'] })),
  remove_placement: placed('placementId'),
  // A row's gesture made at the key (P4): its first op's row, where it stood
  // and where it went, and the kinds of its ops.
  preview_outline_edit: READ,
  apply_outline_edit: {
    target: x => {
      const ops = field(x['edit'], 'ops')
      const all = Array.isArray(ops) ? ops : []
      const first: unknown = all[0]
      return {
        block: str(field(first, 'blockId')),
        parent: str(field(field(first, 'from'), 'parentId')),
        detail: { ops: all.map(o => field(o, 'kind')), to: field(field(first, 'to'), 'parentId') },
      }
    },
  },
  delete_rendering: placed('placementId'),
  // A selection's Delete, every row in one call: the rows go in the detail.
  delete_renderings: about(x => ({ placements: x['placementIds'] })),
  dissolve_library_node: on('blockId'),
  undissolve_library_node: RECEIPT,
  paste_rows: { target: (_x, r) => madeRows(r) },
  undo_paste_rows: RECEIPT,
  redo_paste_rows: RECEIPT,
  duplicate_rows: { target: (_x, r) => madeRows(r) },
  library_node_usage: READ,
  create_link_target: { target: (_x, r) => madeRow(r) },
  create_source_search: { target: (_x, r) => madeRow(r) },
  create_field_formula: { target: (_x, r) => madeRow(r) },
  get_block_references: READ,
  get_unlinked_mentions: READ,
  mentions_unlinked: READ,
  convert_to_clone: placed('containerPlacementId', x => ({ to: x['referencedBlockId'] })),
  reify_placement_to_wrapper: placed('placementId'),
  get_block_ancestors: READ,
  get_block_breadcrumbs: READ,
  pin_block: on('blockId'),
  unpin_block: on('blockId'),
  get_pinned_blocks: READ,

  // --- trash ----------------------------------------------------------------
  trash_block: on('blockId'),
  restore_block: on('blockId'),
  restore_from_trash: on('blockId'),
  unrestore_from_trash: on('blockId'),
  trash_blocks: about(x => ({ blocks: x['blockIds'] })),
  restore_blocks: about(x => ({ blocks: x['blockIds'] })),
  take_away_made: on('blockId'),
  restore_template_declines: on('blockId'),
  restore_removed_row: { target: x => ({ block: str(field(field(x['row'], 'block'), 'id')) }) },
  delete_for_good: about(x => ({ ids: x['ids'] })),
  empty_trash: about(() => ({})),
  is_block_trashed: READ,

  // --- graph: positions are the graph's layout, kept as collapse is ---------
  open_graph: READ,
  graph_names: READ,
  graph_lines: READ,
  graph_lines_whole: READ,
  graph_slots: READ,
  find_graph_nodes: READ,
  get_graph_membership: READ,
  save_graph_places: UPKEEP,
  clear_graph_positions: UPKEEP,

  // --- attachments ----------------------------------------------------------
  get_asset_width: READ,
  reference_parts: READ,
  set_asset_width: on('blockId', x => ({ width: x['width'] ?? null })),

  // --- search nodes, code blocks, Cmd+F ---------------------------------------
  set_block_kind: on('blockId', x => ({ kind: x['kind'] ?? null })),
  set_code_header: on('blockId'),
  // A clipping lands under the row whose PDF it came from (MD2).
  clip_passage: on('hostId', x => ({ place: x['place'] ?? null, path: x['path'] ?? null })),
  list_clippings: READ,
  get_search_query: READ,
  set_search_query: on('blockId'),
  get_block_view: READ,
  view_field_ids: READ,
  view_picture_field_ids: READ,
  fields_taking_node: READ,
  field_offers: READ,
  // Quick capture (W2): the draft landing in today is a new row of yours,
  // logged as one is (docs/plans/capture-draft.md). A blank one lands none.
  file_capture: { target: (_x, r) => madeRow(r) },
  set_block_view: on('blockId'),
  search_all: READ,
  semantic_status: READ,
  list_devices: READ,
  execute_search_query: READ,

  // --- the activity log -----------------------------------------------------
  record_activity_event: READ,
  get_record_activity: READ,
  set_record_activity: UPKEEP,
  list_recent_nodes: READ,
  week_review: READ,
  week_review_group: READ,
  // A node's history (H2): opening a version reads; a Restore is an action.
  history_versions: READ,
  history_open: READ,
  history_close: UPKEEP,
  history_cut: UPKEEP,
  history_today_block: READ,
  history_restore: on('blockId'),
  history_undo_restore: RECEIPT,
  history_redo_restore: RECEIPT,
}

/**
 * Whether a window's call is your gesture, which moves the role of writing
 * the files to this computer (E103, docs/plans/e103-role-handover.md). The
 * EA13 rule is the computer in use: every write the activity log keeps of
 * yours, and two the Graph makes as you use it, a drag's places (a
 * `save_graph_places` without `whole`) and Reset layout. A read, and
 * Aleph's own upkeep, never: labels settling, a tag's block, today's page
 * or a date's made to open it, History's reads and cuts, the log's own
 * switch, and the Graph's layout run over the whole graph. A second
 * computer that opens on today's page moved the role there with no edit.
 */
export function isGesture(channel: string, args: Record<string, unknown>): boolean {
  if (channel === 'clear_graph_positions') return true
  if (channel === 'save_graph_places') return field(args['places'], 'whole') !== true
  const use = CHANNELS[channel]
  return use !== undefined && use !== READ && use !== UPKEEP
}
