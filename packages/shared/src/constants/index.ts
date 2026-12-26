export const ROOT_BLOCK_ID = '00000000-0000-0000-0000-000000000001'
export const LIBRARY_BLOCK_ID = '00000000-0000-0000-0000-000000000002'
export const DAYS_BLOCK_ID = '00000000-0000-0000-0000-000000000003'
export const TAGS_BLOCK_ID = '00000000-0000-0000-0000-000000000004'
export const PROPERTIES_BLOCK_ID = '00000000-0000-0000-0000-000000000005'
export const FAVORITES_BLOCK_ID = '00000000-0000-0000-0000-000000000006'
/**
 * The user's own outline (O7, docs/plans/o7-home-and-library.md): the place to
 * write anything that belongs to no date. The Library files itself and takes
 * no manual rows; Home is where they go.
 */
export const HOME_BLOCK_ID = '00000000-0000-0000-0000-000000000008'

export const ANCHOR_BLOCK_IDS: ReadonlySet<string> = new Set([
  ROOT_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  DAYS_BLOCK_ID,
  TAGS_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  FAVORITES_BLOCK_ID,
])

/**
 * Every anchor's name: the heading a new workspace is written with, and the
 * label a breadcrumb or a listing shows for it. One map; it used to be five.
 */
export const ANCHOR_LABELS: Readonly<Record<string, string>> = {
  [ROOT_BLOCK_ID]: 'Root',
  [HOME_BLOCK_ID]: 'Notebook',
  [LIBRARY_BLOCK_ID]: 'Library',
  [DAYS_BLOCK_ID]: 'Calendar',
  [TAGS_BLOCK_ID]: 'Tags',
  [PROPERTIES_BLOCK_ID]: 'Properties',
  [FAVORITES_BLOCK_ID]: 'Favorites',
}


/**
 * A position that asks the main process to put a placement after every row of
 * its new parent (`positionAfterLast`), for a caller that doesn't hold the
 * list: a row dropped on a tab. No order key is empty.
 */
export const LAST_POSITION = ''
