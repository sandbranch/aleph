// Cmd+F's recent searches (your Inbox, 2026-10-27): ↑ in the empty field
// goes back through them. A search counts once a result of it is opened or
// linked. The last 50, newest first, a search run again moved to the top,
// kept per workspace in this Mac's app data, out of the workspace's files.

import { moveStoredKey } from './kept-tabs.js'

const LIMIT = 50

const keyOf = (workspace: string) => `aleph:recent-searches:${workspace}`

/** The workspace's recent searches, newest first; none when storage is out of reach. */
export function readRecentSearches(workspace: string): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(keyOf(workspace)) ?? '[]')
    return Array.isArray(raw) ? raw.filter((q): q is string => typeof q === 'string' && q.trim() !== '').slice(0, LIMIT) : []
  } catch {
    // why: unreadable storage means no recent searches.
    return []
  }
}

/** Keep `query` as the workspace's newest search. */
export function rememberSearch(workspace: string, query: string): void {
  const q = query.trim()
  if (q === '') return
  const next = [q, ...readRecentSearches(workspace).filter((s) => s !== q)].slice(0, LIMIT)
  try {
    localStorage.setItem(keyOf(workspace), JSON.stringify(next))
  } catch {
    // why: out of reach: the search goes unremembered.
  }
}

/** The recent searches kept for the workspace at `from` move to its folder at `to`, unless `to` has its own (#1694). */
export function moveRecentSearches(from: string, to: string): void {
  moveStoredKey(localStorage, keyOf(from), keyOf(to))
}
