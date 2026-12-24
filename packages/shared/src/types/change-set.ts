// What the writes changed (EA6, docs/plans/ea6-every-write-says-what-it-changed.md).
//
// The main process records each write's rows by temporary triggers, and
// sends what a call's writes changed to every window once the call is done,
// or once the writes made outside a call are: a filed capture, a reload. A
// window reads the rows by id. Besides the blocks whose own rows changed, a
// change set names the blocks whose counts and marks changed with them: a
// trashed block's parents and the blocks it links to, a stand-in's target, a
// tag's carriers when its fields change.

import type { GraphDelta } from './graph.js'

/**
 * What is read whole when it changes: the trash's list, the definitions, the
 * tags' settings, the clippings (a quote made, trashed, restored or turned
 * into one), and the calendar's days (a list of the Calendar, a year or a
 * month changed): a new one's id names no list or row a window shows before.
 * `meaning`: the semantic index's status, at each pass's end (EA9).
 * `formulas`: every formula's value, worked out again (FX2): the keeper
 * rebuilt at a reload, a whole take or a change of the numbers settings.
 */
export type ChangeSetGlobal = 'trash' | 'definitions' | 'tag-settings' | 'clippings' | 'days' | 'meaning' | 'formulas' | 'looks'

/** What one or more writes changed. Ids by kind. */
export interface ChangeSet {
  /** One more for each change set the main process sends. */
  seq: number
  /** The windows whose calls wrote; empty for the main process's own. */
  from: number[]
  /** Blocks whose own row changed: text, kind, task, note, other names, the time it was made. */
  blocks: string[]
  /**
   * Blocks whose edited time alone moved, with the time now (backlog #1910,
   * docs/plans/field-edit-refresh.md): a value of a field of theirs written.
   * Only what shows the time, or orders or filters by it, reads them again;
   * a block in `blocks` is read whole and brings its time, so it is not here.
   * Present only when there are some.
   */
  edited?: Array<[id: string, at: number]>
  /** Lists whose view reads the edited time of an `edited` row of theirs (its sort, group, shown fields or picture): read again whole where shown. Present only when there are some. */
  editedLists?: string[]
  /** Parents whose child lists or views changed; null for the roots. */
  lists: Array<string | null>
  /** Blocks whose places changed: a placement, a stand-in's, a parent trashed or restored. */
  places: string[]
  /** Blocks whose tags changed. */
  tags: string[]
  /** The tags they took or lost, and the tags whose carriers or schema changed. */
  tagNames: string[]
  /** Holders whose fields changed: a value, a field, a hidden field, a tag's fields or lineage. */
  fields: string[]
  /**
   * Blocks whose references changed: a link to them, a value naming them, a
   * place or the trash of a block linking to them. A file link names its path.
   */
  refs: string[]
  /** Search nodes and trails whose question changed. */
  queries: string[]
  /**
   * Search nodes whose results changed, or hold a block that did: read again
   * where shown (EA8, docs/plans/ea8-search-kept-current.md). A query that
   * reads past a block or the clock is named once writing pauses, in a
   * change set of its own.
   */
  results: string[]
  /**
   * Pages whose Related a semantic pass could have changed: a vector it made
   * or took out scores into their list, is one of it, or is one of their own
   * rows' (EA9, docs/plans/ea9-semantic-index-by-change.md, §4).
   */
  related: string[]
  /**
   * Places whose pin on the Map changed (docs/plans/map-section.md, part 2):
   * its notes' counts, its name, its point or reach, its place above, its
   * trash. Their pins are read again where a map shows them, and their
   * Made here where a page shows it.
   */
  pins?: string[]
  /**
   * Formula rows whose values changed (FX2, docs/plans/fx2-formula-rows.md
   * 2.4): a window showing one reads its value again
   * (`read_formula_values`). Present only when there are some.
   */
  formulas?: string[]
  /**
   * What the writes changed of the kept graph (EA14b,
   * docs/plans/ea14-the-graph-at-a-million.md, §1), when they changed it.
   */
  graph?: GraphDelta
  globals: ChangeSetGlobal[]
  /** The index was built again (a reload from the file): read everything. */
  all?: true
  /**
   * Written from another device's log (EA13b, docs/plans/ea13-devices-in-sync.md,
   * §5): every window takes it as another window's write, and the row being
   * typed in as a reload's (LR1).
   */
  device?: true
}

/** The ids of a change set's blocks whose edited time alone moved; none when it names none. */
export function editedIds(set: Pick<ChangeSet, 'edited'>): string[] {
  return set.edited === undefined ? [] : set.edited.map(([id]) => id)
}
