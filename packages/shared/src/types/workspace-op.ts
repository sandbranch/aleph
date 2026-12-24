// The workspace's ops (docs/plans/mcp-and-api.md, One library both use): what
// a caller from outside asks of the workspace, made through Aleph's own
// services by `services/workspace-ops.ts`: the backlog script, and the
// connections you turn on (the MCP, the API), whose steps undo and redo
// replay them.

import type { BlockView } from './view.js'
import type { SearchQuery } from './search.js'

/** A field's value: text (an option by its name), or a node by its ref. */
export type FieldValue = string | { ref: string }

/** Where a row goes among its siblings. */
export type At = 'first' | 'last' | { after: string }

export type WorkspaceOp =
  | {
      op: 'add'
      parent: string
      text: string
      note?: string
      tags?: string[]
      fields?: Record<string, FieldValue | FieldValue[]>
      at?: At
      as?: string
      created?: string
      query?: SearchQuery
      view?: Partial<BlockView>
      /** The new row's id: a redo makes the row an undo took away again. */
      id?: string
    }
  | { op: 'move'; id: string; from?: string; to: string; at?: At }
  | { op: 'text'; id: string; text: string }
  | { op: 'note'; id: string; note: string }
  | { op: 'query'; id: string; query: SearchQuery }
  | { op: 'tag' | 'untag'; id: string; tag: string }
  | { op: 'field'; id: string; field: string; value?: string; ref?: string }
  /**
   * Every value of the field on the row goes. A node the field alone held
   * goes to the Trash when it holds something, as a value you remove does.
   * An undo's (`undo`) takes the values off and leaves their nodes as they
   * are, for the step's own `take-away` and `bring-back` after it (backlog #1852).
   */
  | { op: 'unfield'; id: string; field: string; undo?: boolean }
  | { op: 'tick'; id: string; on?: string }
  | { op: 'untick'; id: string }
  /** A task's state as it was: open, done, or no task. */
  | { op: 'task'; id: string; state: 'todo' | 'done' | null }
  | { op: 'remove'; id: string; from?: string }
  | { op: 'trash'; id: string }
  /** A row a step made, taken away for good (an undo of `add`). */
  | { op: 'take-away'; id: string }
  /**
   * A row taken away or trashed, back where it was (a redo of `add`, an undo
   * of `trash`, of `clone`). A node a removed value took to the Trash comes
   * back with no place, for the value the step gives it next (backlog #1852).
   */
  | { op: 'bring-back'; id: string }
  /**
   * A row whose whole text is one link, made a place of the node it links
   * to as its blur makes it, and left a row holding the link where the blur
   * leaves it one (the redo of an edit that made it one, backlog #1914).
   */
  | { op: 'clone'; id: string }
  /** A new property: a field in a tag's Fields, or with no tag one a node takes by name (set_property, backlog #3). */
  | { op: 'define'; tag?: string; field: string; type?: string; multi?: boolean; options?: string[] }
  | { op: 'definition'; field: string; multi?: boolean; partOf?: boolean }

/**
 * A step a connection made (docs/plans/mcp-and-api.md): one of Aleph's undo
 * steps, named for the app ("Claude: 3 rows under Reunião"), its undo the
 * ops that put the workspace back, its redo the ops that make it again.
 */
export interface ConnectionStep {
  /** The app that made it, its redo run as it; null for a step of yours (Keep page). */
  app: string | null
  label: string
  undo: WorkspaceOp[]
  redo: WorkspaceOp[]
}

/** Settings › Connections, as this Mac keeps it. */
export interface ConnectionsState {
  /** The MCP: AI apps you set up reach the workspace through it. */
  mcp: boolean
  /** The local API: scripts and apps on this Mac, over HTTP on localhost. */
  api: boolean
  /** The API is on and does not serve: another app on this Mac holds its port. */
  apiBlocked: boolean
  /** What every caller shows to be let in. */
  token: string
  /** The API's address. */
  apiUrl: string
  /** The lines to paste into an MCP app's settings. */
  mcpConfig: string
  /**
   * Aleph in Claude Desktop's own settings file (docs/plans/claude-desktop-setup.md),
   * read from the file at each ask. Null where Claude Desktop's settings folder
   * isn't on this computer, or on a system Aleph doesn't look on yet.
   */
  claudeDesktop: ClaudeDesktop | null
}

/** Where this Aleph stands in Claude Desktop's settings file. */
export type ClaudeDesktopState =
  /** The file holds no entry for this Aleph. */
  | { kind: 'not-set-up' }
  /** The entry is right, and Claude hasn't called since Aleph opened. */
  | { kind: 'set-up' }
  /** The entry is right and was written since Claude last called: Claude has to be quit and opened again. */
  | { kind: 'waiting' }
  /** The entry is right, and Claude has called since it was written; `at` is the last call's time, in ms. */
  | { kind: 'connected'; at: number }
  /** The entry is this Aleph's, with another app path, socket or token. */
  | { kind: 'out-of-date' }
  /** Aleph wrote an entry, and it is gone. */
  | { kind: 'taken-out' }
  /**
   * The file can't be read, so Aleph writes nothing: it isn't JSON, it isn't
   * settings as Claude writes them (a list where the servers go), or the
   * system refuses it.
   */
  | { kind: 'unreadable'; problem: 'not-json' | 'not-settings' | 'refused' }

export interface ClaudeDesktop {
  state: ClaudeDesktopState
  /**
   * The write this state answers failed, and why: the system refused it, or
   * the file kept changing while Aleph wrote. Null in every other answer.
   */
  failed: 'refused' | 'busy' | null
}
