// The shapes a reload passes between its parts (split of reload.ts, docs/plans/split-reload.md, seam 1): the texts it takes, what it
// returns, the plan it hands back, the files it read, and the version it reads of each text.
import type { OrgBlock } from '@aleph/org'
import type { TrashUnlinked, TrashValueFrom } from '@aleph/shared'
import type { IndexFiles } from './file-scope.js'
import type { DefinitionHeading, LoadOptions, TagBindings, TreeBlock, TreeStep } from './load.js'

/** The org file's text and the trash file's, as one version of the workspace. */
export interface WorkspaceTexts {
  text: string
  trash: string
}

export type Reloaded =
  | {
      ok: true
      /** Headings whose own rows were written again, came or went. */
      headings: number
      /** Parents whose places were written again. */
      lists: number
      /** The blocks whose own rows were written, came or went: the editors showing one take its text. */
      changed: string[]
      /** The headings that read differently in the text: what the toast counts. */
      outside: number
      /** The rows that hold what changed, by id, with how many of their rows did (the toast's places). */
      places: Array<{ id: string; rows: number }>
    }
  | {
      ok: false
      reason: string
      /** The files a reload by file needs read as well, or every file: it ran with fewer and wrote nothing. */
      need?: string[] | 'all'
      /**
       * A reload by file given a `long` stopped where it would go in turns: the
       * headings it would write, at or past that `long`, or 0 at a turn (a try
       * asked for more files, or read long texts). It wrote nothing, and
       * `reloadByFilesLong` goes on from there.
       */
      long?: number
    }

/**
 * A reload's writes, still to make (`planReload`): `steps` makes them, with
 * no transaction of its own, each `yield` a place it may pause, giving how
 * many of `size` are done. It throws for a file only its own writes show
 * the comparison needs (a field renamed, a link a heading read anew
 * gained), and its caller rolls back; every other is `planReload`'s to ask
 * for, before a step runs.
 */
export interface ReloadPlan {
  /** The headings it writes anew or takes away. */
  size: number
  steps: Generator<number, Reloaded, void>
}

/** What `reloadByHeading` takes beside the texts: the load's template broadcast, and a read by file's scope. */
export type ReloadOptions = Pick<LoadOptions, 'syncTagTemplate'> & {
  now?: number
  /**
   * The id a place written anew takes when another index holds it: the
   * rebuild behind the window's catch-up takes the kept index's (§2).
   */
  placementId?: (blockId: string, parentId: string) => string | undefined
  /** The texts are some of the folder's files (`reloadByFiles`). */
  scope?: ReadScope
}

/**
 * A reload that read some of the folder's files (EA12a): what the others
 * hold is the index's.
 */
export interface ReadScope {
  /** The files the texts hold. */
  files: ReadonlySet<string>
  /** Where the index's blocks are written. */
  where: IndexFiles
  /** The files of `files` read in part (EA15b part 4): the headings that differ, and the ones above them. */
  parts?: ReadonlySet<string>
  /** Each heading the texts hold with children left out, and its file. */
  ajar?: ReadonlyMap<string, string>
  /** Each heading whose list the texts hold by its window (EA15b part 4c), and its file: the alike children at its start and its end left out, but for a neighbour on each side. */
  windowed?: ReadonlyMap<string, string>
  /** The trash file whole, as it loads, where the texts hold the entries the read touches (`trashRead`): the order of those trashed in one minute (#105). */
  trash?: string
}

/** Headings asked of files, by file: each file is read by those headings and the ones above them. */
export type Headings = ReadonlyMap<string, ReadonlySet<string>>

/**
 * The comparison needs files it doesn't hold: it writes nothing, and the
 * reload runs again with them. `need` is the files it needs whole;
 * `headings`, the ones it needs for the headings it names (EA15b part 4c).
 */
export class NeedFiles extends Error {
  constructor(
    readonly need: string[] | 'all',
    readonly headings: Headings = new Map(),
  ) {
    super(need === 'all' ? 'every file' : [...new Set([...need, ...headings.keys()])].join(', '))
  }
}

/** The files of `paths` outside `scope`'s, or none with no scope. */
export function beyond(scope: ReadScope | undefined, paths: Iterable<string | null>): string[] {
  if (scope === undefined) return []
  return [...new Set([...paths].filter((p): p is string => p !== null && !scope.files.has(p)))]
}

/** A place in a parent's list: the block placed, and how (`home`, `link`, `ref`, `def`). */
export interface Entry {
  block: string
  key: string
}

/** One version read by the load's walks. */
export interface Read {
  blocks: OrgBlock[]
  trashed: Map<string, number>
  /** What a Delete everywhere made plain, by entry, as the trash file holds it (docs/plans/restore-puts-links-back.md). */
  unlinked: Map<string, TrashUnlinked>
  /** The row and the field a value's entry left, by entry, as the trash file holds it. */
  from: Map<string, TrashValueFrom>
  definitions: DefinitionHeading[]
  bindings: TagBindings
  tree: TreeStep[]
  /** Each heading of the tree, by id. */
  byId: Map<string, TreeBlock>
  /** Each definition, by id. */
  defs: Map<string, DefinitionHeading>
  /** Each parent's places, in order: an entry's index is its slot. */
  entries: Map<string, Entry[]>
  /** Each parent's places as one string a comparison reads. */
  lists: Map<string, string>
  /** Each block's places, in file order: the parents, as one string. */
  placesOf: Map<string, string>
  /** Each heading's index in the order a load inserts its block: the definitions, then the tree. */
  order: Map<string, number>
}

/** The files a reload by file read, joined: as the index holds them, and as they load. */
export interface FilesTexts {
  before: string
  after: string
  /** Headings changed on both sides, when `after` merges an edit Aleph holds unsaved. */
  conflicts: number
  /** The files read in part, and each heading kept with children left out, with its file (EA15b part 4). */
  parts?: ReadonlySet<string>
  ajar?: ReadonlyMap<string, string>
  /** Each heading whose list is read by its window, with its file (EA15b part 4c). */
  windowed?: ReadonlyMap<string, string>
}
